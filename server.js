process.on('uncaughtException', (err) => {
  console.error('未捕获的异常:', err.message);
  console.error(err.stack);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('未处理的Promise拒绝:', reason);
  console.error('Promise:', promise);
});

const express = require('express');
const cors = require('cors');
const path = require('path');
const {
  initDatabase,
  saveWeatherParams,
  saveIceSnapshot,
  getWeatherHistory,
  getIceSnapshots,
  getSnapshotById,
  deleteSnapshot
} = require('./database');

const app = express();
const PORT = process.env.PORT || 3002;

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/weather', async (req, res) => {
  try {
    const { windSpeed, temperature, liquidWaterContent, medianVolumeDiameter } = req.body;
    if (windSpeed == null || temperature == null) {
      return res.status(400).json({ error: '风速和温度是必填参数' });
    }
    const id = await saveWeatherParams({
      windSpeed,
      temperature,
      liquidWaterContent: liquidWaterContent || 0.3,
      medianVolumeDiameter: medianVolumeDiameter || 20
    });
    res.json({ id, message: '气象参数已保存' });
  } catch (err) {
    console.error('保存气象参数失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/weather', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const history = await getWeatherHistory(limit);
    res.json(history);
  } catch (err) {
    console.error('获取气象历史失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/snapshot', async (req, res) => {
  try {
    const { 
      weatherId, simulationTime, iceShape, 
      liftCoefficient, dragCoefficient, iceMass,
      iceType, maxIceThickness, maxIceThicknessLocation,
      iceThicknessDistribution, hornIcePositions, waterFilmState,
      flowFieldState, dropletPhaseState, multiphaseState
    } = req.body;
    if (simulationTime == null || !iceShape) {
      return res.status(400).json({ error: '模拟时间和冰形是必填参数' });
    }
    const id = await saveIceSnapshot({
      weatherId: weatherId || null,
      simulationTime,
      iceShape,
      liftCoefficient: liftCoefficient || 0,
      dragCoefficient: dragCoefficient || 0,
      iceMass: iceMass || 0,
      iceType: iceType || null,
      maxIceThickness: maxIceThickness || null,
      maxIceThicknessLocation: maxIceThicknessLocation || null,
      iceThicknessDistribution: iceThicknessDistribution || null,
      hornIcePositions: hornIcePositions || null,
      waterFilmState: waterFilmState || null,
      flowFieldState: flowFieldState || null,
      dropletPhaseState: dropletPhaseState || null,
      multiphaseState: multiphaseState || null
    });
    res.json({ id, message: '冰形快照已保存' });
  } catch (err) {
    console.error('保存快照失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/snapshot', async (req, res) => {
  try {
    const weatherId = req.query.weatherId || null;
    const limit = parseInt(req.query.limit) || 100;
    const snapshots = await getIceSnapshots(weatherId, limit);
    res.json(snapshots);
  } catch (err) {
    console.error('获取快照列表失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/snapshot/:id', async (req, res) => {
  try {
    const snapshot = await getSnapshotById(req.params.id);
    if (!snapshot) {
      return res.status(404).json({ error: '快照未找到' });
    }
    res.json(snapshot);
  } catch (err) {
    console.error('获取快照失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/snapshot/:id', async (req, res) => {
  try {
    const changes = await deleteSnapshot(req.params.id);
    if (changes === 0) {
      return res.status(404).json({ error: '快照未找到' });
    }
    res.json({ message: '快照已删除' });
  } catch (err) {
    console.error('删除快照失败:', err);
    res.status(500).json({ error: err.message });
  }
});

app.use((err, req, res, next) => {
  console.error('服务器错误:', err);
  res.status(500).json({ error: '服务器内部错误' });
});

async function startServer() {
  try {
    console.log('Initializing database...');
    await initDatabase();
    console.log('Database initialization complete');

    const server = app.listen(PORT, () => {
      console.log(`Wind turbine icing simulation server running at http://localhost:${PORT}`);
      console.log(`Static files directory: ${path.join(__dirname, 'public')}`);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use`);
        process.exit(1);
      } else {
        console.error('Server error:', err);
      }
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

startServer();
