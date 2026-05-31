const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'icing_simulation.db');

let db = null;
let initPromise = null;

function initDatabase() {
  if (initPromise) return initPromise;

  initPromise = new Promise((resolve, reject) => {
    try {
      db = new sqlite3.Database(dbPath, (err) => {
        if (err) {
          console.error('Database connection error:', err.message);
          console.log('Trying in-memory database...');
          db = new sqlite3.Database(':memory:', (memErr) => {
            if (memErr) {
              reject(memErr);
            } else {
              console.log('Using in-memory database');
              createTables().then(resolve).catch(reject);
            }
          });
        } else {
          console.log('SQLite database connected successfully');
          createTables().then(resolve).catch(reject);
        }
      });
    } catch (err) {
      reject(err);
    }
  });

  return initPromise;
}

function createTables() {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run(`
        CREATE TABLE IF NOT EXISTS weather_params (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
          wind_speed REAL NOT NULL,
          temperature REAL NOT NULL,
          liquid_water_content REAL,
          median_volume_diameter REAL
        )
      `, (err1) => {
        if (err1) {
          console.error('Failed to create weather_params table:', err1);
          reject(err1);
          return;
        }

        db.run(`
          CREATE TABLE IF NOT EXISTS ice_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            weather_id INTEGER,
            simulation_time REAL NOT NULL,
            ice_shape TEXT NOT NULL,
            lift_coefficient REAL,
            drag_coefficient REAL,
            ice_mass REAL,
            ice_type TEXT,
            max_ice_thickness REAL,
            max_ice_thickness_location REAL,
            ice_thickness_distribution TEXT,
            horn_ice_positions TEXT,
            water_film_state TEXT,
            flow_field_state TEXT,
            droplet_phase_state TEXT,
            multiphase_state TEXT,
            FOREIGN KEY (weather_id) REFERENCES weather_params(id)
          )
        `, (err2) => {
          if (err2) {
            console.error('Failed to create ice_snapshots table:', err2);
            reject(err2);
            return;
          }
          
          const alterStatements = [
            'ALTER TABLE ice_snapshots ADD COLUMN flow_field_state TEXT',
            'ALTER TABLE ice_snapshots ADD COLUMN droplet_phase_state TEXT',
            'ALTER TABLE ice_snapshots ADD COLUMN multiphase_state TEXT'
          ];
          
          let completed = 0;
          const executeAlter = (idx) => {
            if (idx >= alterStatements.length) {
              console.log('Database tables initialized (with multiphase columns)');
              resolve();
              return;
            }
            db.run(alterStatements[idx], (err) => {
              if (err && !err.message.includes('duplicate column name')) {
                console.error('Warning: ALTER TABLE failed:', err.message);
              }
              executeAlter(idx + 1);
            });
          };
          executeAlter(0);
        });
      });
    });
  });
}

function saveWeatherParams(params) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      try {
        const sql = `
          INSERT INTO weather_params (wind_speed, temperature, liquid_water_content, median_volume_diameter)
          VALUES (?, ?, ?, ?)
        `;
        db.run(
          sql,
          [
            params.windSpeed,
            params.temperature,
            params.liquidWaterContent,
            params.medianVolumeDiameter
          ],
          function(err) {
            if (err) {
              console.error('DB insert error:', err.message);
              reject(err);
            } else {
              resolve(this.lastID);
            }
          }
        );
      } catch (err) {
        console.error('Save weather params error:', err.message);
        reject(err);
      }
    });
  });
}

function saveIceSnapshot(snapshot) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      try {
        const iceShapeStr = JSON.stringify(snapshot.iceShape);
        const thicknessDistStr = snapshot.iceThicknessDistribution ? 
          JSON.stringify(snapshot.iceThicknessDistribution) : null;
        const hornPositionsStr = snapshot.hornIcePositions ? 
          JSON.stringify(snapshot.hornIcePositions) : null;
        const waterFilmStr = snapshot.waterFilmState ? 
          JSON.stringify(snapshot.waterFilmState) : null;
        const flowFieldStr = snapshot.flowFieldState ? 
          JSON.stringify(snapshot.flowFieldState) : null;
        const dropletPhaseStr = snapshot.dropletPhaseState ? 
          JSON.stringify(snapshot.dropletPhaseState) : null;
        const multiphaseStr = snapshot.multiphaseState ? 
          JSON.stringify(snapshot.multiphaseState) : null;

        const sql = `
          INSERT INTO ice_snapshots 
          (weather_id, simulation_time, ice_shape, lift_coefficient, drag_coefficient, ice_mass,
           ice_type, max_ice_thickness, max_ice_thickness_location, 
           ice_thickness_distribution, horn_ice_positions, water_film_state,
           flow_field_state, droplet_phase_state, multiphase_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        db.run(
          sql,
          [
            snapshot.weatherId,
            snapshot.simulationTime,
            iceShapeStr,
            snapshot.liftCoefficient,
            snapshot.dragCoefficient,
            snapshot.iceMass,
            snapshot.iceType || null,
            snapshot.maxIceThickness || null,
            snapshot.maxIceThicknessLocation || null,
            thicknessDistStr,
            hornPositionsStr,
            waterFilmStr,
            flowFieldStr,
            dropletPhaseStr,
            multiphaseStr
          ],
          function(err) {
            if (err) {
              console.error('DB insert error:', err.message);
              reject(err);
            } else {
              resolve(this.lastID);
            }
          }
        );
      } catch (err) {
        console.error('Save snapshot error:', err.message);
        reject(err);
      }
    });
  });
}

function getWeatherHistory(limit = 50) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      db.all(
        'SELECT * FROM weather_params ORDER BY timestamp DESC LIMIT ?',
        [limit],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });
  });
}

function getIceSnapshots(weatherId = null, limit = 100) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      if (weatherId) {
        db.all(
          'SELECT * FROM ice_snapshots WHERE weather_id = ? ORDER BY timestamp DESC LIMIT ?',
          [weatherId, limit],
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
          }
        );
      } else {
        db.all(
          'SELECT * FROM ice_snapshots ORDER BY timestamp DESC LIMIT ?',
          [limit],
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
          }
        );
      }
    });
  });
}

function getSnapshotById(id) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      db.get(
        `SELECT s.*, w.wind_speed, w.temperature 
         FROM ice_snapshots s 
         LEFT JOIN weather_params w ON s.weather_id = w.id 
         WHERE s.id = ?`,
        [id],
        (err, row) => {
          if (err) {
            reject(err);
          } else if (row) {
            try {
              row.ice_shape = JSON.parse(row.ice_shape);
            } catch (e) {
              row.ice_shape = [];
            }
            try {
              if (row.ice_thickness_distribution) {
                row.ice_thickness_distribution = JSON.parse(row.ice_thickness_distribution);
              }
            } catch (e) {
              row.ice_thickness_distribution = null;
            }
            try {
              if (row.horn_ice_positions) {
                row.horn_ice_positions = JSON.parse(row.horn_ice_positions);
              }
            } catch (e) {
              row.horn_ice_positions = null;
            }
            try {
              if (row.water_film_state) {
                row.water_film_state = JSON.parse(row.water_film_state);
              }
            } catch (e) {
              row.water_film_state = null;
            }
            try {
              if (row.flow_field_state) {
                row.flow_field_state = JSON.parse(row.flow_field_state);
              }
            } catch (e) {
              row.flow_field_state = null;
            }
            try {
              if (row.droplet_phase_state) {
                row.droplet_phase_state = JSON.parse(row.droplet_phase_state);
              }
            } catch (e) {
              row.droplet_phase_state = null;
            }
            try {
              if (row.multiphase_state) {
                row.multiphase_state = JSON.parse(row.multiphase_state);
              }
            } catch (e) {
              row.multiphase_state = null;
            }
            resolve(row);
          } else {
            resolve(null);
          }
        }
      );
    });
  });
}

function deleteSnapshot(id) {
  return initDatabase().then(() => {
    return new Promise((resolve, reject) => {
      db.run('DELETE FROM ice_snapshots WHERE id = ?', [id], function(err) {
        if (err) reject(err);
        else resolve(this.changes || 0);
      });
    });
  });
}

process.on('exit', () => {
  if (db) {
    try {
      db.close();
    } catch (e) {}
  }
});

module.exports = {
  initDatabase,
  saveWeatherParams,
  saveIceSnapshot,
  getWeatherHistory,
  getIceSnapshots,
  getSnapshotById,
  deleteSnapshot
};
