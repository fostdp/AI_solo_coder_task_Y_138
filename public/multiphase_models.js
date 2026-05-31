const PHASE_TYPES = {
  AIR: 'air',
  DROPLET: 'droplet',
  WATER_FILM: 'water_film',
  ICE: 'ice'
};

const ICE_TYPES = {
  RIME: 'rime',
  GLAZE: 'glaze',
  MIXED: 'mixed'
};

const SPLASH_CRITERIA = {
  MIN_DIAMETER: 30,
  MIN_IMPACT_VELOCITY: 10,
  REBOUND_THRESHOLD: 0.3,
  BREAKUP_THRESHOLD: 0.6
};

class FlowField {
  constructor(windSpeed, temperature, pressure = 101325) {
    this.windSpeed = windSpeed;
    this.temperature = temperature;
    this.pressure = pressure;
    this.airDensity = 1.225 * (288.15 / (273.15 + temperature)) * (pressure / 101325);
    this.airViscosity = 1.789e-5 * Math.pow((273.15 + temperature) / 288.15, 1.5) * 
                       (288.15 + 110.4) / (273.15 + temperature + 110.4);
    this.soundSpeed = 340.3 * Math.sqrt((273.15 + temperature) / 288.15);
    this.machNumber = windSpeed / this.soundSpeed;
  }

  getVelocityAt(x, y, chord, angleRad) {
    const xc = x / chord;
    const yc = y / chord;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const uLocal = this.windSpeed * (cosA + 0.3 * Math.sin(2 * Math.PI * xc) * Math.exp(-Math.abs(yc) * 3));
    const vLocal = this.windSpeed * (sinA - 0.2 * Math.cos(2 * Math.PI * xc) * Math.exp(-Math.abs(yc) * 3));
    return { u: uLocal, v: vLocal, magnitude: Math.sqrt(uLocal * uLocal + vLocal * vLocal) };
  }

  getShearStressAt(waterFilmThickness, localVelocity) {
    if (waterFilmThickness < 1e-9) return 0;
    const reynolds = this.airDensity * localVelocity * waterFilmThickness / this.airViscosity;
    const cf = reynolds < 1000 ? 1.328 / Math.sqrt(reynolds) : 0.074 / Math.pow(reynolds, 0.2);
    return 0.5 * this.airDensity * localVelocity * localVelocity * Math.min(cf, 0.01);
  }
}

class DropletPhase {
  constructor(flowField, lwc, mvd, chord) {
    this.flowField = flowField;
    this.lwc = lwc;
    this.mvd = mvd;
    this.chord = chord;
    this.waterDensity = 1000;
    this.dropletDensity = 999.8;
  }

  calculateCollectionEfficiency(xc, angleRad) {
    const k = (this.dropletDensity * this.mvd * this.mvd * 1e-12 * this.flowField.windSpeed) / 
              (9 * Math.PI * this.flowField.airViscosity * this.chord);
    const stagnation = 0.3 + (angleRad * 180 / Math.PI / 90) * 0.15;
    const distanceFromStagnation = Math.abs(xc - stagnation);
    const baseEfficiency = 0.2 + 0.6 * (1 - Math.exp(-k * 5));
    return Math.max(0, baseEfficiency * Math.exp(-distanceFromStagnation * 4));
  }

  calculateImpingementRate(xc, y, angleRad) {
    const collectionEff = this.calculateCollectionEfficiency(xc, angleRad);
    const localVel = this.flowField.getVelocityAt(xc * this.chord, y, this.chord, angleRad);
    const lwcKg = this.lwc / 1000;
    return collectionEff * lwcKg * localVel.magnitude;
  }

  checkSplash(impactVelocity, dropletDiameter) {
    const diameterIn = dropletDiameter || this.mvd;
    const splashEnergy = 0.5 * this.dropletDensity * Math.PI * Math.pow(diameterIn * 1e-6 / 2, 3) * 
                         (1 - 0.001 * Math.abs(this.flowField.temperature)) * impactVelocity * impactVelocity;
    const surfaceEnergy = 4 * Math.PI * Math.pow(diameterIn * 1e-6 / 2, 2) * 0.076;
    const weberNumber = this.dropletDensity * impactVelocity * impactVelocity * 
                        dropletDiameter * 1e-6 / 0.076;
    const splashProbability = Math.min(1, Math.max(0, (weberNumber - 30) / 100));
    let splashType = 'stick';
    let reboundVelocity = 0;
    let splashMassFraction = 0;
    let secondaryDropletCount = 0;

    if (diameterIn >= SPLASH_CRITERIA.MIN_DIAMETER) {
      if (impactVelocity >= SPLASH_CRITERIA.MIN_IMPACT_VELOCITY && 
          splashProbability > SPLASH_CRITERIA.BREAKUP_THRESHOLD) {
        splashType = 'breakup';
        splashMassFraction = 0.3 + 0.4 * splashProbability;
        secondaryDropletCount = Math.floor(3 + 8 * splashProbability);
        reboundVelocity = impactVelocity * 0.15 * (1 + Math.random() * 0.2);
      } else if (impactVelocity >= SPLASH_CRITERIA.MIN_IMPACT_VELOCITY && 
                 splashProbability > SPLASH_CRITERIA.REBOUND_THRESHOLD) {
        splashType = 'rebound';
        splashMassFraction = 0.1 + 0.2 * splashProbability;
        secondaryDropletCount = 1;
        reboundVelocity = impactVelocity * 0.4 * (1 + Math.random() * 0.3);
      } else if (diameterIn >= SPLASH_CRITERIA.MIN_DIAMETER) {
        splashType = 'deposit';
        splashMassFraction = 0;
        reboundVelocity = 0;
      } else {
        splashType = 'stick';
        splashMassFraction = 0;
        reboundVelocity = 0;
      }
    } else {
      splashType = 'stick';
      splashMassFraction = 0;
      reboundVelocity = 0;
    }

    return {
      splashType,
      splashProbability,
      weberNumber,
      splashEnergy,
      surfaceEnergy,
      splashMassFraction,
      reboundVelocity,
      secondaryDropletCount,
      depositMassFraction: 1 - splashMassFraction
    };
  }

  generateSecondaryDroplets(primaryDroplet, splashResult, normalVector) {
    const droplets = [];
    if (splashResult.secondaryDropletCount === 0) return droplets;

    const baseDiameter = primaryDroplet.diameter * Math.pow(1 / splashResult.secondaryDropletCount, 1/3);
    const speed = splashResult.reboundVelocity || (this.flowField.windSpeed * 0.2);

    for (let i = 0; i < splashResult.secondaryDropletCount; i++) {
      const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.8;
      const baseAngle = Math.atan2(normalVector.v, normalVector.u);
      const totalAngle = baseAngle + spreadAngle;
      droplets.push({
        x: primaryDroplet.x,
        y: primaryDroplet.y,
        u: Math.cos(totalAngle) * speed * (0.8 + Math.random() * 0.4),
        v: Math.sin(totalAngle) * speed * (0.8 + Math.random() * 0.4),
        diameter: baseDiameter * (0.5 + Math.random()),
        mass: primaryDroplet.mass * splashResult.splashMassFraction / splashResult.secondaryDropletCount,
        temperature: this.flowField.temperature,
        isSecondary: true,
        lifetime: 0
      });
    }
    return droplets;
  }
}

class WaterFilmPhase {
  constructor(flowField, chord, numSections = 20) {
    this.flowField = flowField;
    this.chord = chord;
    this.numSections = numSections;
    this.sections = this.initializeSections();
    this.waterDensity = 1000;
    this.waterViscosity = 1.787e-3 * Math.exp(0.05 * Math.abs(flowField.temperature));
    this.surfaceTension = 0.076 * (1 - 0.0015 * Math.abs(flowField.temperature));
    this.rotationalSpeed = 2.0;
    this.spanwisePosition = 0.5;
  }

  initializeSections() {
    const sections = [];
    for (let i = 0; i <= this.numSections; i++) {
      sections.push({
        xc: i / this.numSections,
        thickness: 0,
        mass: 0,
        temperature: 0,
        flowVelocity: { chordwise: 0, spanwise: 0 },
        runbackMass: 0,
        freezingRate: 0
      });
    }
    return sections;
  }

  getSectionIndex(xc) {
    return Math.max(0, Math.min(this.numSections, Math.floor(xc * this.numSections)));
  }

  addMass(xc, mass, temperature) {
    const idx = this.getSectionIndex(xc);
    this.sections[idx].mass += mass;
    this.sections[idx].thickness = this.sections[idx].mass / (this.waterDensity * this.chord / this.numSections * 0.1);
    this.sections[idx].temperature = (this.sections[idx].temperature * (this.sections[idx].mass - mass) + 
                                      temperature * mass) / Math.max(this.sections[idx].mass, 1e-10);
  }

  calculateFlowDynamics(xc, localShearStress, angleRad) {
    const idx = this.getSectionIndex(xc);
    const section = this.sections[idx];
    
    if (section.thickness < 1e-9) {
      section.flowVelocity = { chordwise: 0, spanwise: 0 };
      return section.flowVelocity;
    }

    const h = section.thickness;
    const gravity = 9.81;
    const centrifugalAcceleration = this.rotationalSpeed * this.rotationalSpeed * 
                                    this.spanwisePosition * this.chord * 5;

    const effectiveViscosity = this.waterViscosity * 0.01;
    const chordwiseShear = localShearStress * 2.5 / (effectiveViscosity * this.waterDensity);
    const chordwiseGravity = gravity * Math.sin(angleRad) / effectiveViscosity;
    const chordwiseVelocity = (chordwiseShear + chordwiseGravity) * h * h * 1.5;

    const spanwiseShear = localShearStress * 0.3 / (effectiveViscosity * this.waterDensity);
    const spanwiseCentrifugal = centrifugalAcceleration / effectiveViscosity;
    const spanwiseVelocity = (spanwiseShear + spanwiseCentrifugal) * h * h;

    section.flowVelocity = {
      chordwise: Math.min(Math.max(chordwiseVelocity, 0.0001), 20),
      spanwise: Math.min(Math.max(spanwiseVelocity, 0.0001), 10)
    };

    return section.flowVelocity;
  }

  advect(dt, angleRad) {
    const newSections = JSON.parse(JSON.stringify(this.sections));
    const dx = this.chord / this.numSections;

    for (let i = 0; i < this.numSections; i++) {
      const section = this.sections[i];
      if (section.mass < 1e-10) continue;

      const velocity = section.flowVelocity;
      const courantChord = Math.abs(velocity.chordwise) * dt / dx;
      const courantSpan = Math.abs(velocity.spanwise) * dt / dx;

      if (courantChord > 0.5 || courantSpan > 0.5) {
        const courant = Math.max(courantChord, courantSpan);
        dt = 0.4 * dx / Math.max(Math.abs(velocity.chordwise), Math.abs(velocity.spanwise), 1e-6);
      }

      const chordwiseFlux = velocity.chordwise * section.thickness * 0.1;
      const spanwiseFlux = velocity.spanwise * section.thickness * 0.1 * 0.5;

      const massToMove = section.mass * Math.min(0.5, (Math.abs(chordwiseFlux) + Math.abs(spanwiseFlux)) * dt / section.thickness);
      const chordwiseFraction = Math.abs(chordwiseFlux) / (Math.abs(chordwiseFlux) + Math.abs(spanwiseFlux) + 1e-10);
      const spanwiseFraction = 1 - chordwiseFraction;

      const chordwiseMass = massToMove * chordwiseFraction;
      const spanwiseMass = massToMove * spanwiseFraction;

      let targetIdx = i + (chordwiseFlux > 0 ? 1 : -1);
      targetIdx = Math.max(0, Math.min(this.numSections - 1, targetIdx));

      if (targetIdx !== i) {
        newSections[i].mass -= chordwiseMass;
        newSections[targetIdx].mass += chordwiseMass;
      }

      newSections[i].mass -= spanwiseMass;
      newSections[i].mass = Math.max(0, newSections[i].mass);
    }

    for (let i = 0; i <= this.numSections; i++) {
      newSections[i].thickness = newSections[i].mass / (this.waterDensity * dx * 0.1);
      if (newSections[i].thickness > 0) {
        newSections[i].temperature = this.sections[i].temperature;
      }
    }

    this.sections = newSections;
    return dt;
  }

  calculateRunback(xc) {
    const idx = this.getSectionIndex(xc);
    const section = this.sections[idx];
    const totalVelocity = Math.sqrt(section.flowVelocity.chordwise ** 2 + 
                                     section.flowVelocity.spanwise ** 2);
    return Math.min(0.5, totalVelocity / 20);
  }

  getFilmThicknessAt(xc) {
    const idx = this.getSectionIndex(xc);
    return this.sections[idx].thickness;
  }

  getRunbackFractionAt(xc) {
    return this.calculateRunback(xc);
  }

  getTotalMass() {
    return this.sections.reduce((sum, s) => sum + s.mass, 0);
  }

  getThicknessDistribution() {
    return this.sections.map(s => ({
      xc: s.xc,
      thickness: s.thickness,
      mass: s.mass
    }));
  }

  getState() {
    return {
      thickness: this.sections.reduce((max, s) => Math.max(max, s.thickness), 0),
      averageThickness: this.getTotalMass() / (this.waterDensity * this.chord * 0.1),
      totalMass: this.getTotalMass(),
      maxChordwiseVelocity: Math.max(...this.sections.map(s => s.flowVelocity.chordwise)),
      maxSpanwiseVelocity: Math.max(...this.sections.map(s => s.flowVelocity.spanwise)),
      runbackFraction: Math.max(...this.sections.map((_, i) => this.calculateRunback(i / this.numSections))),
      thicknessDistribution: this.getThicknessDistribution()
    };
  }
}

class IcePhase {
  constructor(chord, numSections = 20) {
    this.chord = chord;
    this.numSections = numSections;
    this.sections = this.initializeSections();
    this.iceDensity = 917;
    this.totalMass = 0;
    this.iceType = ICE_TYPES.RIME;
    this.hornIcePositions = [];
    this.maxThickness = 0;
    this.maxThicknessLocation = 0;
  }

  initializeSections() {
    const sections = [];
    for (let i = 0; i <= this.numSections; i++) {
      sections.push({
        xc: i / this.numSections,
        upper: { thickness: 0, mass: 0, iceType: ICE_TYPES.RIME },
        lower: { thickness: 0, mass: 0, iceType: ICE_TYPES.RIME }
      });
    }
    return sections;
  }

  getSectionIndex(xc) {
    return Math.max(0, Math.min(this.numSections, Math.floor(xc * this.numSections)));
  }

  addIce(xc, mass, upper, iceType, waterFilmThickness = 0) {
    const idx = this.getSectionIndex(xc);
    const side = upper ? 'upper' : 'lower';
    
    this.sections[idx][side].mass += mass;
    this.sections[idx][side].thickness = this.sections[idx][side].mass / 
                                          (this.iceDensity * this.chord / this.numSections * 0.1);
    this.sections[idx][side].iceType = iceType;
    this.totalMass += mass;

    if (this.sections[idx][side].thickness > this.maxThickness) {
      this.maxThickness = this.sections[idx][side].thickness;
      this.maxThicknessLocation = xc;
    }

    if (iceType === ICE_TYPES.GLAZE && waterFilmThickness > 0.001) {
      this.updateHornIce(xc, idx, upper);
    }
  }

  updateHornIce(xc, idx, upper) {
    const section = this.sections[idx];
    const side = upper ? 'upper' : 'lower';
    const thickness = section[side].thickness;
    const neighborIdx = upper ? Math.max(0, idx - 2) : Math.min(this.numSections, idx + 2);
    const neighborThickness = this.sections[neighborIdx][side].thickness;

    if (thickness > neighborThickness * 1.5 && thickness > 0.02) {
      const existingIdx = this.hornIcePositions.findIndex(h => 
        Math.abs(h.xc - xc) < 0.1 && h.upper === upper);
      
      if (existingIdx >= 0) {
        this.hornIcePositions[existingIdx].strength = Math.min(1, 
          this.hornIcePositions[existingIdx].strength + 0.05);
        this.hornIcePositions[existingIdx].thickness = thickness;
      } else {
        this.hornIcePositions.push({
          xc,
          upper,
          thickness,
          strength: 0.3,
          type: upper ? (xc < 0.4 ? 'upper_front' : 'upper_rear') : 
                        (xc < 0.4 ? 'lower_front' : 'lower_rear')
        });
      }
    }
  }

  determineOverallIceType(temperature, mvd, windSpeed) {
    const tempFactor = Math.max(0, Math.min(1, (temperature + 20) / 25));
    const sizeFactor = Math.max(0, Math.min(1, (mvd - 5) / 45));
    const windFactor = Math.max(0, Math.min(1, (windSpeed - 5) / 25));
    const glazeScore = tempFactor * 0.6 + sizeFactor * 0.3 + windFactor * 0.1;

    if (glazeScore > 0.6) {
      this.iceType = ICE_TYPES.GLAZE;
    } else if (glazeScore > 0.4) {
      this.iceType = ICE_TYPES.MIXED;
    } else {
      this.iceType = ICE_TYPES.RIME;
    }
    return this.iceType;
  }

  getThicknessDistribution() {
    const distribution = [];
    for (let i = 0; i <= this.numSections; i++) {
      const s = this.sections[i];
      distribution.push({
        xc: s.xc,
        upper: s.upper.thickness,
        lower: s.lower.thickness,
        total: s.upper.thickness + s.lower.thickness
      });
    }
    return distribution;
  }

  getIceProfile(airfoil, angleRad) {
    const profile = [];
    const centerX = 0;
    const centerY = 0;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    for (const point of airfoil) {
      const idx = this.getSectionIndex(point.xc);
      const side = point.upper ? 'upper' : 'lower';
      const thickness = this.sections[idx][side].thickness;
      
      const normalAngle = point.upper ? Math.PI / 2 + angleRad : -Math.PI / 2 + angleRad;
      const dx = Math.cos(normalAngle) * thickness * 1000;
      const dy = Math.sin(normalAngle) * thickness * 1000;

      let hornOffset = 0;
      for (const horn of this.hornIcePositions) {
        if (horn.upper === point.upper && Math.abs(horn.xc - point.xc) < 0.15) {
          hornOffset = horn.thickness * horn.strength * 0.5 * 1000;
        }
      }

      profile.push({
        x: point.x + dx + hornOffset * Math.cos(normalAngle),
        y: point.y + dy + hornOffset * Math.sin(normalAngle),
        upper: point.upper,
        xc: point.xc,
        thickness: thickness + hornOffset / 1000
      });
    }
    return profile;
  }

  getState() {
    return {
      iceType: this.iceType,
      totalMass: this.totalMass,
      maxThickness: this.maxThickness,
      maxThicknessLocation: this.maxThicknessLocation,
      hornIcePositions: [...this.hornIcePositions],
      thicknessDistribution: this.getThicknessDistribution()
    };
  }
}

class MultiphaseIcingModel {
  constructor(params) {
    this.windSpeed = params.windSpeed;
    this.temperature = params.temperature;
    this.lwc = params.lwc;
    this.mvd = params.mvd;
    this.chord = params.chord || 1.5;
    this.angleDeg = params.angleDeg || 5;
    this.angleRad = this.angleDeg * Math.PI / 180;

    this.flowField = new FlowField(this.windSpeed, this.temperature);
    this.dropletPhase = new DropletPhase(this.flowField, this.lwc, this.mvd, this.chord);
    this.waterFilm = new WaterFilmPhase(this.flowField, this.chord);
    this.icePhase = new IcePhase(this.chord);

    this.time = 0;
    this.droplets = [];
    this.splashDroplets = [];
  }

  setAngle(angleDeg) {
    this.angleDeg = angleDeg;
    this.angleRad = angleDeg * Math.PI / 180;
  }

  updateParameters(params) {
    if (params.windSpeed !== undefined) this.windSpeed = params.windSpeed;
    if (params.temperature !== undefined) this.temperature = params.temperature;
    if (params.lwc !== undefined) this.lwc = params.lwc;
    if (params.mvd !== undefined) this.mvd = params.mvd;
    if (params.angleDeg !== undefined) this.setAngle(params.angleDeg);

    this.flowField = new FlowField(this.windSpeed, this.temperature);
    this.dropletPhase = new DropletPhase(this.flowField, this.lwc, this.mvd, this.chord);
  }

  step(dt) {
    this.time += dt;
    const maxCourantDt = this.updateDroplets(dt);
    const actualDt = Math.min(dt, maxCourantDt);
    
    this.updateWaterFilm(actualDt);
    this.updateIceGrowth(actualDt);
    
    this.icePhase.determineOverallIceType(this.temperature, this.mvd, this.windSpeed);
    
    return actualDt;
  }

  spawnDroplets(count, airfoilPoints) {
    const leadingX = Math.min(...airfoilPoints.map(p => p.x));
    const trailingX = Math.max(...airfoilPoints.map(p => p.x));
    const minY = Math.min(...airfoilPoints.map(p => p.y));
    const maxY = Math.max(...airfoilPoints.map(p => p.y));

    for (let i = 0; i < count; i++) {
      const spawnX = leadingX - 100 - Math.random() * 50;
      const spawnY = minY + Math.random() * (maxY - minY + 100) - 50;
      const localVel = this.flowField.getVelocityAt(
        (spawnX - leadingX) / this.chord * 0.25,
        spawnY / this.chord,
        this.chord,
        this.angleRad
      );
      const diameter = this.mvd * (0.5 + Math.random());
      this.droplets.push({
        x: spawnX,
        y: spawnY,
        u: localVel.u * 0.9 + this.windSpeed * 0.5,
        v: localVel.v * 0.5,
        diameter,
        mass: Math.PI * Math.pow(diameter * 1e-6 / 2, 3) * 4 / 3 * 999.8,
        temperature: this.temperature,
        isSecondary: false,
        lifetime: 0,
        splashCount: 0
      });
    }
  }

  updateDroplets(dt) {
    const newDroplets = [];
    const minDt = dt;

    for (const droplet of this.droplets) {
      droplet.lifetime += dt;
      
      const xc = droplet.x / (this.chord * 250);
      const localVel = this.flowField.getVelocityAt(droplet.x, droplet.y, this.chord, this.angleRad);
      
      const relaxationTime = (droplet.diameter * droplet.diameter * 1e-12 * 999.8) / 
                             (18 * this.flowField.airViscosity);
      const stokes = relaxationTime * localVel.magnitude / this.chord;
      
      const du = (localVel.u - droplet.u) / Math.max(relaxationTime, 1e-6);
      const dv = (localVel.v - droplet.v) / Math.max(relaxationTime, 1e-6);
      
      droplet.u += du * dt;
      droplet.v += dv * dt;
      droplet.x += droplet.u * dt * 250;
      droplet.y += droplet.v * dt * 250;

      if (droplet.x > this.chord * 250 + 100 || 
          Math.abs(droplet.y) > 500 || 
          droplet.lifetime > 5) {
        continue;
      }

      newDroplets.push(droplet);
    }

    this.droplets = newDroplets;
    
    const newSplashDroplets = [];
    for (const droplet of this.splashDroplets) {
      droplet.lifetime += dt;
      droplet.x += droplet.u * dt * 250;
      droplet.y += droplet.v * dt * 250;
      droplet.v += 9.81 * dt * 250;

      if (droplet.lifetime < 2) {
        newSplashDroplets.push(droplet);
      }
    }
    this.splashDroplets = newSplashDroplets;

    return Math.min(dt, 0.05);
  }

  handleImpact(droplet, airfoilPoint, normalVector) {
    const impactVelocity = Math.sqrt((droplet.u - normalVector.u * 10) ** 2 + 
                                     (droplet.v - normalVector.v * 10) ** 2);
    const splashResult = this.dropletPhase.checkSplash(impactVelocity, droplet.diameter);
    
    const depositMass = droplet.mass * splashResult.depositMassFraction;
    this.waterFilm.addMass(airfoilPoint.xc, depositMass, this.temperature);

    if (splashResult.splashType !== 'stick' && !droplet.isSecondary && droplet.splashCount < 3) {
      const secondary = this.dropletPhase.generateSecondaryDroplets(
        droplet, splashResult, normalVector
      );
      for (const sd of secondary) {
        sd.splashCount = (droplet.splashCount || 0) + 1;
        this.splashDroplets.push(sd);
      }
    }

    return splashResult;
  }

  updateWaterFilm(dt) {
    for (let i = 0; i <= this.waterFilm.numSections; i++) {
      const xc = i / this.waterFilm.numSections;
      const localVel = this.flowField.getVelocityAt(
        xc * this.chord * 250, 0, this.chord, this.angleRad
      );
      const shearStress = this.flowField.getShearStressAt(
        this.waterFilm.sections[i].thickness, localVel.magnitude
      );
      this.waterFilm.calculateFlowDynamics(xc, shearStress, this.angleRad);
    }
    this.waterFilm.advect(dt, this.angleRad);
  }

  updateIceGrowth(dt) {
    if (this.temperature >= 0) return;

    const latentHeat = 334000;
    const heatCapacity = 4217;
    const freezingFraction = Math.min(1, Math.abs(this.temperature) * heatCapacity / latentHeat);

    for (let i = 0; i <= this.waterFilm.numSections; i++) {
      const section = this.waterFilm.sections[i];
      if (section.mass < 1e-10) continue;

      const impingementRate = this.dropletPhase.calculateImpingementRate(
        section.xc, 0, this.angleRad
      );
      const runback = this.waterFilm.calculateRunback(section.xc);
      
      const availableMass = (section.mass + impingementRate * dt * 0.1) * (1 - runback * 0.3);
      const massToFreeze = availableMass * freezingFraction * 0.01;

      if (massToFreeze > 0) {
        this.icePhase.addIce(section.xc, massToFreeze * 0.7, true, 
                             this.icePhase.iceType, section.thickness);
        this.icePhase.addIce(section.xc, massToFreeze * 0.3, false, 
                             this.icePhase.iceType, section.thickness);
        section.mass -= massToFreeze;
        section.thickness = section.mass / (this.waterFilm.waterDensity * 
                                            this.chord / this.waterFilm.numSections * 0.1);
      }
    }
  }

  getAerodynamics() {
    const alpha = this.angleRad;
    const cleanCl = 2 * Math.PI * Math.sin(alpha) * (1 + 0.008);
    const cleanCd = 0.008 + 0.01 * Math.sin(alpha) ** 2;

    const iceState = this.icePhase.getState();
    const waterFilmState = this.waterFilm.getState();

    let icePenalty = Math.min(iceState.totalMass * 0.15, 0.5);
    let iceDrag = iceState.totalMass * 0.08 * (1 + Math.abs(this.angleDeg) / 30);

    if (iceState.iceType === ICE_TYPES.GLAZE) {
      icePenalty *= 1.4;
      iceDrag *= 1.6;
      icePenalty += (iceState.maxThickness / 0.08) * 0.1;
      iceDrag += iceState.hornIcePositions.length * 0.01;
    } else if (iceState.iceType === ICE_TYPES.MIXED) {
      icePenalty *= 1.2;
      iceDrag *= 1.3;
    }

    if (iceState.thicknessDistribution.length > 0) {
      const roughnessEffect = iceState.thicknessDistribution.reduce(
        (sum, t) => sum + t.total, 0
      ) / iceState.thicknessDistribution.length;
      iceDrag += roughnessEffect * 0.5;
    }

    iceDrag += waterFilmState.averageThickness * 0.3;

    let cl = cleanCl * (1 - icePenalty * 0.3);
    let cd = cleanCd + iceDrag;

    if (this.temperature < -10 && iceState.totalMass > 0.01) {
      cl *= 0.95;
      cd *= 1.1;
    }

    if (iceState.iceType === ICE_TYPES.GLAZE) {
      const stallAngle = (12 - iceState.maxThickness * 50) * Math.PI / 180;
      if (Math.abs(alpha) > Math.max(stallAngle, 8 * Math.PI / 180)) {
        cl *= Math.max(0.5, 1 - (Math.abs(alpha) - stallAngle) * 3);
        cd *= 1.2;
      }
    } else if (iceState.totalMass > 0.05) {
      const stallAngle = 15 * Math.PI / 180;
      if (Math.abs(alpha) > stallAngle) {
        cl *= Math.max(0.6, 1 - (Math.abs(alpha) - stallAngle) * 2);
      }
    }

    return {
      lift: Math.max(-2, Math.min(3, cl)),
      drag: Math.max(0.005, Math.min(2, cd)),
      icePenalty,
      stallAngle: iceState.iceType === ICE_TYPES.GLAZE ? 
        (12 - iceState.maxThickness * 50) : 15
    };
  }

  getCompleteState() {
    return {
      time: this.time,
      flowField: {
        windSpeed: this.windSpeed,
        temperature: this.temperature,
        machNumber: this.flowField.machNumber,
        reynoldsNumber: this.flowField.airDensity * this.windSpeed * this.chord / 
                        this.flowField.airViscosity
      },
      dropletPhase: {
        lwc: this.lwc,
        mvd: this.mvd,
        activeDroplets: this.droplets.length,
        splashDroplets: this.splashDroplets.length
      },
      waterFilm: this.waterFilm.getState(),
      ice: this.icePhase.getState(),
      aerodynamics: this.getAerodynamics()
    };
  }
}

function determineIceType(temperature, mvd, windSpeed) {
  const tempFactor = Math.max(0, Math.min(1, (temperature + 20) / 25));
  const sizeFactor = Math.max(0, Math.min(1, (mvd - 5) / 45));
  const windFactor = Math.max(0, Math.min(1, (windSpeed - 5) / 25));
  const glazeScore = tempFactor * 0.6 + sizeFactor * 0.3 + windFactor * 0.1;

  if (glazeScore > 0.6) return ICE_TYPES.GLAZE;
  if (glazeScore > 0.4) return ICE_TYPES.MIXED;
  return ICE_TYPES.RIME;
}

function calculateWaterFilmFlow(impingementRate, windSpeed, temperature) {
  const shearStress = 0.5 * 1.225 * windSpeed * windSpeed * 0.005;
  const surfaceTension = 0.072 * (1 + (temperature - 20) * 0.002);
  const filmThickness = Math.cbrt((3 * impingementRate * 0.001 * surfaceTension) / (shearStress * 1000));
  const flowVelocity = (shearStress * filmThickness * filmThickness) / (3 * 0.000001789 * 1000);

  return {
    thickness: Math.min(filmThickness, 0.005),
    flowVelocity: flowVelocity,
    spanwiseVelocity: flowVelocity * 0.3,
    runbackFraction: Math.min(flowVelocity / 10, 0.4)
  };
}

function computeAerodynamics(iceMass, angleDeg, temperature, iceType, thicknessDistribution, maxThickness) {
  const alpha = angleDeg * Math.PI / 180;
  const cleanCl = 2 * Math.PI * Math.sin(alpha) * (1 + 0.008);
  const cleanCd = 0.008 + 0.01 * Math.sin(alpha) ** 2;

  let icePenalty = Math.min(iceMass * 0.15, 0.5);
  let iceDrag = iceMass * 0.08 * (1 + Math.abs(angleDeg) / 30);

  if (iceType === ICE_TYPES.GLAZE) {
    icePenalty *= 1.4;
    iceDrag *= 1.6;
    icePenalty += (maxThickness / 0.08) * 0.1;
  } else if (iceType === ICE_TYPES.MIXED) {
    icePenalty *= 1.2;
    iceDrag *= 1.3;
  }

  if (thicknessDistribution && thicknessDistribution.length > 0) {
    const roughnessEffect = thicknessDistribution.reduce((sum, t) => sum + (t.total || t.thickness), 0) / thicknessDistribution.length;
    iceDrag += roughnessEffect * 0.5;
  }

  let cl = cleanCl * (1 - icePenalty * 0.3);
  let cd = cleanCd + iceDrag;

  if (temperature < -10 && iceMass > 0.01) {
    cl *= 0.95;
    cd *= 1.1;
  }

  if (iceType === ICE_TYPES.GLAZE) {
    const stallAngle = (12 - maxThickness * 50) * Math.PI / 180;
    if (Math.abs(alpha) > Math.max(stallAngle, 8 * Math.PI / 180)) {
      cl *= Math.max(0.5, 1 - (Math.abs(alpha) - stallAngle) * 3);
      cd *= 1.2;
    }
  } else if (iceMass > 0.05) {
    const stallAngle = 15 * Math.PI / 180;
    if (Math.abs(alpha) > stallAngle) {
      cl *= Math.max(0.6, 1 - (Math.abs(alpha) - stallAngle) * 2);
    }
  }

  return { lift: Math.max(-2, Math.min(3, cl)), drag: Math.max(0.005, Math.min(2, cd)) };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PHASE_TYPES,
    ICE_TYPES,
    SPLASH_CRITERIA,
    FlowField,
    DropletPhase,
    WaterFilmPhase,
    IcePhase,
    MultiphaseIcingModel,
    determineIceType,
    calculateWaterFilmFlow,
    computeAerodynamics
  };
}
