const canvas = document.getElementById('simulationCanvas');
const ctx = canvas.getContext('2d');

const {
  PHASE_TYPES,
  ICE_TYPES,
  SPLASH_CRITERIA,
  MultiphaseIcingModel,
  determineIceType,
  calculateWaterFilmFlow,
  computeAerodynamics
} = window;

const state = {
  running: false,
  paused: false,
  simTime: 0,
  simSpeed: 1,
  windSpeed: 10,
  temperature: -5,
  lwc: 0.3,
  mvd: 20,
  angleOfAttack: 5,
  currentWeatherId: null,
  iceShape: null,
  iceMass: 0,
  droplets: [],
  splashDroplets: [],
  airfoil: null,
  coefficients: { lift: 0, drag: 0 },
  lastFrameTime: 0,
  icingRate: 0,
  iceType: 'rime',
  iceThicknessDistribution: [],
  hornIcePositions: [],
  maxIceThickness: 0,
  maxIceThicknessLocation: 0,
  waterFilmState: null,
  multiphaseModel: null,
  multiphaseState: null,
  aeroHistory: {
    time: [],
    lift: [],
    drag: [],
    ratio: [],
    iceMass: [],
    maxLength: 200
  }
};

const NACA_PROFILE = '2412';
const CHORD_LENGTH = 1.5;
const SCALE = 250;
const CANVAS_WIDTH = canvas.width;
const CANVAS_HEIGHT = canvas.height;

function generateAirfoil(nacaStr, chord) {
  const m = parseInt(nacaStr[0]) / 100;
  const p = parseInt(nacaStr[1]) / 10;
  const t = parseInt(nacaStr.slice(2)) / 100;

  const points = [];
  const numPoints = 100;

  for (let i = 0; i <= numPoints; i++) {
    const xc = i / numPoints;
    const beta = Math.acos(1 - 2 * xc);

    let yt;
    if (xc <= p) {
      yt = (m / (p * p)) * (2 * p * xc - xc * xc);
    } else {
      yt = (m / ((1 - p) * (1 - p))) * ((1 - 2 * p) + 2 * p * xc - xc * xc);
    }

    if (p === 0) {
      yt = 0;
    }

    const yc = 5 * t * (0.2969 * Math.sqrt(xc) - 0.1260 * xc - 0.3516 * xc * xc
      + 0.2843 * xc * xc * xc - 0.1015 * xc * xc * xc * xc);

    let theta;
    if (xc <= p) {
      theta = Math.atan((2 * m / (p * p)) * (p - xc));
    } else {
      theta = Math.atan((2 * m / ((1 - p) * (1 - p))) * (p - xc));
    }

    if (p === 0) {
      theta = 0;
    }

    const xu = xc - yc * Math.sin(theta);
    const yu = yt + yc * Math.cos(theta);
    const xl = xc + yc * Math.sin(theta);
    const yl = -yt + yc * Math.cos(theta);

    points.push({ x: xu * chord, y: yu * chord, upper: true, xc: xc });
    points.push({ x: xl * chord, y: yl * chord, upper: false, xc: xc });
  }

  return points;
}

function transformAirfoil(airfoil, angleDeg, centerX, centerY) {
  const angleRad = angleDeg * Math.PI / 180;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);

  return airfoil.map(p => ({
    x: centerX + p.x * SCALE * cosA - p.y * SCALE * sinA,
    y: centerY - p.x * SCALE * sinA - p.y * SCALE * cosA,
    upper: p.upper,
    xc: p.xc
  }));
}

function initMultiphaseModel() {
  if (typeof MultiphaseIcingModel !== 'undefined') {
    state.multiphaseModel = new MultiphaseIcingModel({
      windSpeed: state.windSpeed,
      temperature: state.temperature,
      lwc: state.lwc,
      mvd: state.mvd,
      chord: CHORD_LENGTH,
      angleDeg: state.angleOfAttack
    });
    console.log('✅ 多相流结冰模型已初始化');
  } else {
    console.warn('⚠️ MultiphaseIcingModel 不可用，使用简化模型');
  }
}

function updateMultiphaseParameters() {
  if (state.multiphaseModel) {
    state.multiphaseModel.updateParameters({
      windSpeed: state.windSpeed,
      temperature: state.temperature,
      lwc: state.lwc,
      mvd: state.mvd,
      angleDeg: state.angleOfAttack
    });
  }
}

function generateIceShape(airfoil, iceMass, temperature, angleDeg, mvd, windSpeed) {
  const iceProfile = [];
  const upperSurface = airfoil.filter(p => p.upper);
  const lowerSurface = airfoil.filter(p => !p.upper);

  upperSurface.sort((a, b) => a.x - b.x);
  lowerSurface.sort((a, b) => a.x - b.x);

  const centerX = CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4;
  const centerY = CANVAS_HEIGHT / 2;

  const angleRad = angleDeg * Math.PI / 180;

  const iceType = determineIceType(temperature, mvd, windSpeed);
  state.iceType = iceType;

  const baseThickness = Math.min(iceMass * 0.8, 0.08);

  const stagnationFrac = 0.3 + (angleDeg / 90) * 0.15;
  const stagnationX = centerX + stagnationFrac * CHORD_LENGTH * SCALE * Math.cos(angleRad);
  const stagnationY = centerY - stagnationFrac * CHORD_LENGTH * SCALE * Math.sin(angleRad);

  const impingementRate = 0.3 + (windSpeed / 30) * 0.4;
  const waterFilm = calculateWaterFilmFlow(impingementRate, windSpeed, temperature);
  state.waterFilmState = waterFilm;

  const thicknessDistribution = [];
  const hornPositions = [];

  let maxThickness = 0;
  let maxThicknessLoc = 0;

  for (let i = 0; i < upperSurface.length; i++) {
    const p = upperSurface[i];
    const xcNorm = p.xc;

    const distFromStag = Math.sqrt((p.x - stagnationX) ** 2 + (p.y - stagnationY) ** 2) / (SCALE * CHORD_LENGTH);
    const impingementDecay = Math.exp(-distFromStag * 3);

    let localThickness;
    let hornMultiplier = 1;

    if (iceType === ICE_TYPES.GLAZE) {
      const hornZone1 = Math.exp(-((xcNorm - 0.25) ** 2) / 0.02);
      const hornZone2 = Math.exp(-((xcNorm - 0.55) ** 2) / 0.02);
      hornMultiplier = 1 + hornZone1 * 1.5 + hornZone2 * 0.8;

      if (hornZone1 > 0.3) {
        hornPositions.push({ x: p.x, y: p.y, strength: hornZone1, type: 'upper_front' });
      }
      if (hornZone2 > 0.3) {
        hornPositions.push({ x: p.x, y: p.y, strength: hornZone2, type: 'upper_rear' });
      }

      const runbackEffect = Math.max(0, (xcNorm - stagnationFrac) * 2) * waterFilm.runbackFraction;
      localThickness = baseThickness * impingementDecay * hornMultiplier * (1 - runbackEffect * 0.3);

      localThickness += baseThickness * runbackEffect * 0.2 * Math.exp(-((xcNorm - 0.7) ** 2) / 0.1);

    } else if (iceType === ICE_TYPES.MIXED) {
      const hornZone = Math.exp(-((xcNorm - 0.3) ** 2) / 0.04);
      hornMultiplier = 1 + hornZone * 0.6;

      if (hornZone > 0.3) {
        hornPositions.push({ x: p.x, y: p.y, strength: hornZone, type: 'upper' });
      }

      localThickness = baseThickness * impingementDecay * hornMultiplier;

    } else {
      localThickness = baseThickness * impingementDecay;
    }

    if (temperature > -3 && iceType !== ICE_TYPES.RIME) {
      localThickness *= 0.85;
    } else if (temperature < -10 && iceType === ICE_TYPES.RIME) {
      localThickness *= 1.15;
    }

    if (localThickness > maxThickness) {
      maxThickness = localThickness;
      maxThicknessLoc = xcNorm;
    }

    thicknessDistribution.push({ xc: xcNorm, thickness: localThickness, upper: true });

    const normal = calculateNormal(airfoil, i, true);
    iceProfile.push({
      x: p.x + normal.x * localThickness * SCALE,
      y: p.y + normal.y * localThickness * SCALE,
      upper: true,
      xc: xcNorm
    });
  }

  for (let i = 0; i < lowerSurface.length; i++) {
    const p = lowerSurface[i];
    const xcNorm = p.xc;

    const distFromStag = Math.sqrt((p.x - stagnationX) ** 2 + (p.y - stagnationY) ** 2) / (SCALE * CHORD_LENGTH);
    const impingementDecay = Math.exp(-distFromStag * 4);

    let localThickness;

    if (iceType === ICE_TYPES.GLAZE) {
      const runbackEffect = Math.max(0, (xcNorm - stagnationFrac) * 2) * waterFilm.runbackFraction * 0.5;
      localThickness = baseThickness * impingementDecay * 0.5 * (1 + runbackEffect);

      if (runbackEffect > 0.2 && xcNorm > 0.4) {
        hornPositions.push({ x: p.x, y: p.y, strength: runbackEffect * 0.5, type: 'lower_runback' });
      }
    } else {
      localThickness = baseThickness * impingementDecay * 0.4;
    }

    thicknessDistribution.push({ xc: xcNorm, thickness: localThickness, upper: false });

    const normal = calculateNormal(airfoil, i, false);
    iceProfile.push({
      x: p.x + normal.x * localThickness * SCALE,
      y: p.y + normal.y * localThickness * SCALE,
      upper: false,
      xc: xcNorm
    });
  }

  state.iceThicknessDistribution = thicknessDistribution;
  state.hornIcePositions = hornPositions;
  state.maxIceThickness = maxThickness;
  state.maxIceThicknessLocation = maxThicknessLoc;

  return iceProfile;
}

function calculateNormal(airfoil, index, isUpper) {
  const surface = airfoil.filter(p => p.upper === isUpper);
  surface.sort((a, b) => isUpper ? a.x - b.x : a.x - b.x);

  if (surface.length < 2) return { x: 0, y: -1 };

  const i = Math.min(index, surface.length - 2);
  const p1 = surface[i];
  const p2 = surface[i + 1];

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.sqrt(dx * dx + dy * dy);

  if (len < 0.001) return { x: 0, y: -1 };

  let nx = -dy / len;
  let ny = dx / len;

  if (isUpper && ny > 0) { nx = -nx; ny = -ny; }
  if (!isUpper && ny < 0) { nx = -nx; ny = -ny; }

  return { x: nx, y: ny };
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
    const roughnessEffect = thicknessDistribution.reduce((sum, t) => sum + t.thickness, 0) / thicknessDistribution.length;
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

function createDroplet() {
  const x = CANVAS_WIDTH + Math.random() * 50 + 20;
  const y = 100 + Math.random() * (CANVAS_HEIGHT - 200);
  const size = Math.random() * 3 + 1;
  const speed = state.windSpeed * 15 + Math.random() * 20;

  return {
    x, y,
    vx: -speed,
    vy: (Math.random() - 0.5) * 10,
    size,
    frozen: false,
    opacity: 0.8,
    lifetime: 0,
    maxLifetime: 8 + Math.random() * 4,
    splashed: false
  };
}

function updateDroplets(dt) {
  const centerX = CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4;
  const centerY = CANVAS_HEIGHT / 2;

  state.droplets.forEach(d => {
    d.lifetime += dt;

    const angleRad = state.angleOfAttack * Math.PI / 180;
    const airflowX = -state.windSpeed * 15 * Math.cos(angleRad);
    const airflowY = state.windSpeed * 15 * Math.sin(angleRad);

    d.vx += (airflowX - d.vx) * dt * 2;
    d.vy += (airflowY - d.vy) * dt * 2;

    d.x += d.vx * dt;
    d.y += d.vy * dt;

    const dx = d.x - centerX;
    const dy = d.y - centerY;
    const dist = Math.sqrt(dx * dx + dy * dy);

    if (dist < CHORD_LENGTH * SCALE * 0.6 && !d.frozen) {
      const impactSpeed = Math.sqrt(d.vx * d.vx + d.vy * d.vy);
      const splashThreshold = state.mvd > 25 ? 150 : 200;

      if (impactSpeed > splashThreshold && state.iceType === ICE_TYPES.GLAZE) {
        d.splashed = true;
        d.opacity = 0.4;
        d.vx *= 0.3;
        d.vy += (Math.random() - 0.5) * 50;
      } else {
        d.frozen = true;
        d.opacity = 0.3;
      }
    }
  });

  state.droplets = state.droplets.filter(d =>
    d.x > -50 && d.y > -50 && d.y < CANVAS_HEIGHT + 50 && d.lifetime < d.maxLifetime
  );

  const spawnRate = Math.floor(state.windSpeed * state.lwc * 2);
  for (let i = 0; i < spawnRate; i++) {
    if (Math.random() < 0.3) {
      state.droplets.push(createDroplet());
    }
  }
}

function calculateIcing(dt) {
  if (state.temperature >= 0) return 0;

  const collectionEfficiency = 0.3 + (state.windSpeed / 30) * 0.4;
  const lwcKg = state.lwc / 1000;
  const freezingFraction = Math.min(1, Math.abs(state.temperature) / 10);

  let massRate = collectionEfficiency * lwcKg * state.windSpeed * CHORD_LENGTH * 0.1 * freezingFraction;

  if (state.iceType === ICE_TYPES.GLAZE) {
    const waterFilm = state.waterFilmState || { runbackFraction: 0 };
    massRate *= (1 - waterFilm.runbackFraction * 0.3);
  }

  if (state.windSpeed > 15) {
    massRate *= 1 + (state.windSpeed - 15) * 0.02;
  }

  return massRate * dt;
}

function drawBackground() {
  const gradient = ctx.createLinearGradient(0, 0, 0, CANVAS_HEIGHT);
  gradient.addColorStop(0, '#0a1628');
  gradient.addColorStop(0.5, '#0d1f3c');
  gradient.addColorStop(1, '#060f1f');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  ctx.strokeStyle = 'rgba(0, 212, 255, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 0; x < CANVAS_WIDTH; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, CANVAS_HEIGHT);
    ctx.stroke();
  }
  for (let y = 0; y < CANVAS_HEIGHT; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(CANVAS_WIDTH, y);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  const centerY = CANVAS_HEIGHT / 2;
  ctx.beginPath();
  ctx.moveTo(50, centerY);
  ctx.lineTo(CANVAS_WIDTH - 50, centerY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx.font = '12px sans-serif';
  ctx.fillText('气流方向', CANVAS_WIDTH - 80, centerY - 10);

  ctx.fillStyle = 'rgba(0, 212, 255, 0.3)';
  for (let i = 0; i < 15; i++) {
    const y = 50 + i * 30;
    ctx.beginPath();
    ctx.moveTo(CANVAS_WIDTH - 50 - i * 2, y);
    ctx.lineTo(CANVAS_WIDTH - 100 - i * 2, y);
    ctx.strokeStyle = `rgba(0, 212, 255, ${0.1 + Math.random() * 0.2})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function drawIceTypeLabel() {
  const iceTypeNames = {
    [ICE_TYPES.RIME]: '霜冰 Rime Ice',
    [ICE_TYPES.GLAZE]: '明冰 Glaze Ice',
    [ICE_TYPES.MIXED]: '混合冰 Mixed Ice'
  };

  const iceTypeColors = {
    [ICE_TYPES.RIME]: '#88ccff',
    [ICE_TYPES.GLAZE]: '#ffaa44',
    [ICE_TYPES.MIXED]: '#cc88ff'
  };

  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.fillRect(16, 140, 180, 30);
  ctx.strokeStyle = iceTypeColors[state.iceType] || '#88ccff';
  ctx.lineWidth = 1;
  ctx.strokeRect(16, 140, 180, 30);

  ctx.fillStyle = iceTypeColors[state.iceType] || '#88ccff';
  ctx.font = 'bold 13px sans-serif';
  ctx.fillText(iceTypeNames[state.iceType] || 'Unknown', 28, 160);
}

function drawAirfoil(airfoil, iceShape) {
  if (iceShape && iceShape.length > 0) {
    const upperIce = iceShape.filter(p => p.upper);
    const lowerIce = iceShape.filter(p => !p.upper);
    upperIce.sort((a, b) => a.x - b.x);
    lowerIce.sort((a, b) => b.x - a.x);

    ctx.beginPath();
    if (upperIce.length > 0) {
      ctx.moveTo(upperIce[0].x, upperIce[0].y);
      upperIce.forEach(p => ctx.lineTo(p.x, p.y));
    }
    lowerIce.forEach(p => ctx.lineTo(p.x, p.y));
    ctx.closePath();

    let iceGradient;
    if (state.iceType === ICE_TYPES.GLAZE) {
      iceGradient = ctx.createLinearGradient(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      iceGradient.addColorStop(0, 'rgba(180, 140, 80, 0.85)');
      iceGradient.addColorStop(0.5, 'rgba(220, 180, 100, 0.9)');
      iceGradient.addColorStop(1, 'rgba(150, 120, 70, 0.8)');
    } else if (state.iceType === ICE_TYPES.MIXED) {
      iceGradient = ctx.createLinearGradient(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      iceGradient.addColorStop(0, 'rgba(180, 180, 220, 0.85)');
      iceGradient.addColorStop(0.5, 'rgba(200, 200, 240, 0.9)');
      iceGradient.addColorStop(1, 'rgba(160, 160, 200, 0.8)');
    } else {
      iceGradient = ctx.createLinearGradient(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      iceGradient.addColorStop(0, 'rgba(150, 220, 255, 0.9)');
      iceGradient.addColorStop(0.5, 'rgba(180, 240, 255, 0.95)');
      iceGradient.addColorStop(1, 'rgba(120, 200, 255, 0.85)');
    }

    ctx.fillStyle = iceGradient;
    ctx.fill();

    ctx.strokeStyle = state.iceType === ICE_TYPES.GLAZE ? 'rgba(255, 200, 100, 0.6)' : 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (state.iceType === ICE_TYPES.GLAZE && state.hornIcePositions.length > 0) {
      ctx.fillStyle = 'rgba(255, 170, 60, 0.6)';
      state.hornIcePositions.forEach(horn => {
        const normal = calculateNormal(airfoil, Math.floor(horn.x / CANVAS_WIDTH * 100), horn.type.includes('lower') ? false : true);
        const hornLength = horn.strength * state.maxIceThickness * SCALE * 2;
        ctx.beginPath();
        ctx.arc(horn.x + normal.x * hornLength * 0.3, horn.y + normal.y * hornLength * 0.3, 3 + horn.strength * 4, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    for (let i = 0; i < 20; i++) {
      const surface = upperIce.length > 0 ? upperIce : [];
      if (surface.length > 0) {
        const p = surface[Math.floor(i % surface.length)];
        ctx.beginPath();
        ctx.arc(p.x + (Math.random() - 0.5) * 10, p.y + (Math.random() - 0.5) * 10, 2 + Math.random() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const upperSurface = airfoil.filter(p => p.upper);
  const lowerSurface = airfoil.filter(p => !p.upper);
  upperSurface.sort((a, b) => a.x - b.x);
  lowerSurface.sort((a, b) => b.x - a.x);

  ctx.beginPath();
  ctx.moveTo(upperSurface[0].x, upperSurface[0].y);
  upperSurface.forEach(p => ctx.lineTo(p.x, p.y));
  lowerSurface.forEach(p => ctx.lineTo(p.x, p.y));
  ctx.closePath();

  const bladeGradient = ctx.createLinearGradient(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  bladeGradient.addColorStop(0, '#3a4a6a');
  bladeGradient.addColorStop(0.5, '#5a6a8a');
  bladeGradient.addColorStop(1, '#2a3a5a');
  ctx.fillStyle = bladeGradient;
  ctx.fill();

  ctx.strokeStyle = '#1a2a4a';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(upperSurface[0].x, upperSurface[0].y);
  upperSurface.forEach(p => ctx.lineTo(p.x, p.y));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawDroplets() {
  const allDroplets = [...(state.droplets || []), ...(state.splashDroplets || [])];
  
  allDroplets.forEach(d => {
    const size = d.size || Math.max(1.5, Math.min(5, d.diameter / 10));
    const opacity = d.opacity !== undefined ? d.opacity : 0.7;
    
    ctx.beginPath();
    ctx.arc(d.x, d.y, size, 0, Math.PI * 2);

    if (d.isSecondary || d.splashed) {
      ctx.fillStyle = `rgba(255, 180, 80, ${opacity * 0.8})`;
      ctx.shadowColor = 'rgba(255, 150, 50, 0.7)';
      ctx.shadowBlur = 6;
    } else if (d.frozen) {
      ctx.fillStyle = `rgba(180, 240, 255, ${opacity})`;
      ctx.shadowColor = 'rgba(150, 220, 255, 0.8)';
      ctx.shadowBlur = 8;
    } else {
      ctx.fillStyle = `rgba(100, 200, 255, ${opacity * 0.6})`;
      ctx.shadowBlur = 0;
    }

    ctx.fill();
    ctx.shadowBlur = 0;
  });
}

function drawWaterFilm() {
  if (!state.waterFilmState || !state.airfoil) return;

  const centerX = CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4;
  const centerY = CANVAS_HEIGHT / 2;
  const thickness = state.waterFilmState.averageThickness || 0;
  
  if (thickness < 1e-7) return;

  const visualThickness = Math.min(20, thickness * 1e7 * 3);

  ctx.save();
  ctx.globalAlpha = 0.5 + Math.min(0.4, thickness * 1e7 * 0.05);
  
  const upperPoints = state.airfoil.filter(p => p.upper).sort((a, b) => a.x - b.x);
  const lowerPoints = state.airfoil.filter(p => !p.upper).sort((a, b) => a.x - b.x);

  ctx.strokeStyle = 'rgba(100, 220, 255, 0.6)';
  ctx.lineWidth = visualThickness;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (upperPoints.length > 1) {
    ctx.beginPath();
    ctx.moveTo(upperPoints[0].x, upperPoints[0].y);
    for (let i = 1; i < upperPoints.length; i++) {
      ctx.lineTo(upperPoints[i].x, upperPoints[i].y);
    }
    ctx.stroke();
  }

  if (lowerPoints.length > 1) {
    ctx.beginPath();
    ctx.moveTo(lowerPoints[0].x, lowerPoints[0].y);
    for (let i = 1; i < lowerPoints.length; i++) {
      ctx.lineTo(lowerPoints[i].x, lowerPoints[i].y);
    }
    ctx.stroke();
  }

  ctx.restore();

  if (state.waterFilmState.maxChordwiseVelocity > 0.1) {
    const arrowStartX = centerX + CHORD_LENGTH * SCALE * 0.4;
    const arrowStartY = centerY - 80;
    const arrowLength = Math.min(60, state.waterFilmState.maxChordwiseVelocity * 30);
    
    ctx.save();
    ctx.strokeStyle = 'rgba(100, 220, 255, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(arrowStartX, arrowStartY);
    ctx.lineTo(arrowStartX + arrowLength, arrowStartY);
    ctx.stroke();
    
    ctx.beginPath();
    ctx.moveTo(arrowStartX + arrowLength, arrowStartY);
    ctx.lineTo(arrowStartX + arrowLength - 6, arrowStartY - 4);
    ctx.lineTo(arrowStartX + arrowLength - 6, arrowStartY + 4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(100, 220, 255, 0.8)';
    ctx.fill();
    
    ctx.fillStyle = 'rgba(100, 220, 255, 0.9)';
    ctx.font = '11px sans-serif';
    ctx.fillText(`水膜流动: ${state.waterFilmState.maxChordwiseVelocity.toFixed(2)} m/s`, 
                 arrowStartX, arrowStartY - 8);
    
    if (state.waterFilmState.maxSpanwiseVelocity > 0.1) {
      ctx.fillText(`展向流动: ${state.waterFilmState.maxSpanwiseVelocity.toFixed(2)} m/s`,
                   arrowStartX, arrowStartY + 20);
    }
    ctx.restore();
  }
}

function drawSplashIndicators() {
  if (!state.multiphaseState || !state.multiphaseState.dropletPhase) return;
  
  const splashCount = state.multiphaseState.dropletPhase.splashDroplets || 0;
  if (splashCount === 0) return;

  ctx.save();
  ctx.fillStyle = 'rgba(255, 180, 80, 0.9)';
  ctx.font = 'bold 12px sans-serif';
  ctx.fillText(`💦 飞溅水滴: ${splashCount}`, CANVAS_WIDTH - 160, 38);
  
  if (state.mvd >= SPLASH_CRITERIA.MIN_DIAMETER && 
      state.windSpeed >= SPLASH_CRITERIA.MIN_IMPACT_VELOCITY) {
    ctx.fillStyle = 'rgba(255, 150, 50, 0.9)';
    ctx.fillText(`⚠ 飞溅活跃 (MVD≥30μm, V≥10m/s)`, CANVAS_WIDTH - 280, 58);
  }
  ctx.restore();
}

function drawAeroCurves() {
  const hist = state.aeroHistory;
  if (hist.time.length < 2) return;

  const chartX = CANVAS_WIDTH - 280;
  const chartY = CANVAS_HEIGHT - 180;
  const chartW = 260;
  const chartH = 160;
  const padding = { top: 20, right: 10, bottom: 25, left: 45 };
  const plotW = chartW - padding.left - padding.right;
  const plotH = chartH - padding.top - padding.bottom;

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.fillRect(chartX, chartY, chartW, chartH);
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.3)';
  ctx.lineWidth = 1;
  ctx.strokeRect(chartX, chartY, chartW, chartH);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = 'bold 11px sans-serif';
  ctx.fillText('气动性能时间序列', chartX + padding.left + 40, chartY + padding.top - 5);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 0.5;
  for (let i = 0; i <= 4; i++) {
    const y = chartY + padding.top + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(chartX + padding.left, y);
    ctx.lineTo(chartX + chartW - padding.right, y);
    ctx.stroke();
  }

  const n = hist.time.length;
  const getX = (i) => chartX + padding.left + (i / (hist.maxLength - 1)) * plotW;

  const maxLift = Math.max(...hist.lift, 1.5);
  const getLiftY = (v) => chartY + padding.top + (1 - v / maxLift) * plotH * 0.8;

  ctx.strokeStyle = '#00ff88';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(getX(0), getLiftY(hist.lift[0]));
  for (let i = 1; i < n; i++) {
    ctx.lineTo(getX(i), getLiftY(hist.lift[i]));
  }
  ctx.stroke();

  const maxDrag = Math.max(...hist.drag, 0.5);
  const getDragY = (v) => chartY + padding.top + (1 - v / maxDrag) * plotH * 0.8;

  ctx.strokeStyle = '#ff6644';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(getX(0), getDragY(hist.drag[0]));
  for (let i = 1; i < n; i++) {
    ctx.lineTo(getX(i), getDragY(hist.drag[i]));
  }
  ctx.stroke();

  ctx.fillStyle = '#00ff88';
  ctx.fillRect(chartX + padding.left + 10, chartY + chartH - 15, 10, 10);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.font = '10px sans-serif';
  ctx.fillText('升力 Cl', chartX + padding.left + 25, chartY + chartH - 6);

  ctx.fillStyle = '#ff6644';
  ctx.fillRect(chartX + padding.left + 80, chartY + chartH - 15, 10, 10);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.fillText('阻力 Cd', chartX + padding.left + 95, chartY + chartH - 6);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.font = '9px sans-serif';
  ctx.fillText(maxLift.toFixed(1), chartX + 5, chartY + padding.top + 4);
  ctx.fillText('0', chartX + 20, chartY + chartH - padding.bottom);

  if (n > 0) {
    const timeRange = hist.time[n - 1] - hist.time[0];
    ctx.fillText(`t=${hist.time[0].toFixed(0)}s`, chartX + padding.left, chartY + chartH - 5);
    ctx.fillText(`t=${hist.time[n - 1].toFixed(0)}s`, chartX + chartW - padding.right - 35, chartY + chartH - 5);
  }

  ctx.restore();
}

function drawIceGrowthCurve() {
  const hist = state.aeroHistory;
  if (hist.time.length < 2 || hist.iceMass.length < 2) return;

  const chartX = CANVAS_WIDTH - 280;
  const chartY = CANVAS_HEIGHT - 360;
  const chartW = 260;
  const chartH = 160;
  const padding = { top: 20, right: 10, bottom: 25, left: 55 };
  const plotW = chartW - padding.left - padding.right;
  const plotH = chartH - padding.top - padding.bottom;

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.fillRect(chartX, chartY, chartW, chartH);
  ctx.strokeStyle = 'rgba(100, 200, 255, 0.3)';
  ctx.lineWidth = 1;
  ctx.strokeRect(chartX, chartY, chartW, chartH);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = 'bold 11px sans-serif';
  ctx.fillText('冰质量累积', chartX + padding.left + 50, chartY + padding.top - 5);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 0.5;
  for (let i = 0; i <= 4; i++) {
    const y = chartY + padding.top + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(chartX + padding.left, y);
    ctx.lineTo(chartX + chartW - padding.right, y);
    ctx.stroke();
  }

  const n = hist.time.length;
  const getX = (i) => chartX + padding.left + (i / (hist.maxLength - 1)) * plotW;
  const maxIce = Math.max(...hist.iceMass, 0.1);
  const getIceY = (v) => chartY + padding.top + (1 - v / maxIce) * plotH;

  const gradient = ctx.createLinearGradient(chartX, chartY, chartX, chartY + chartH);
  gradient.addColorStop(0, 'rgba(100, 200, 255, 0.8)');
  gradient.addColorStop(1, 'rgba(100, 200, 255, 0.1)');

  ctx.beginPath();
  ctx.moveTo(getX(0), chartY + chartH - padding.bottom);
  for (let i = 0; i < n; i++) {
    ctx.lineTo(getX(i), getIceY(hist.iceMass[i]));
  }
  ctx.lineTo(getX(n - 1), chartY + chartH - padding.bottom);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.strokeStyle = '#64c8ff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(getX(0), getIceY(hist.iceMass[0]));
  for (let i = 1; i < n; i++) {
    ctx.lineTo(getX(i), getIceY(hist.iceMass[i]));
  }
  ctx.stroke();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.font = '9px sans-serif';
  ctx.fillText((maxIce * 1000).toFixed(0) + 'g', chartX + 5, chartY + padding.top + 4);
  ctx.fillText('0g', chartX + 25, chartY + chartH - padding.bottom);

  if (n > 0) {
    ctx.fillText(`t=${hist.time[0].toFixed(0)}s`, chartX + padding.left, chartY + chartH - 5);
    ctx.fillText(`t=${hist.time[n - 1].toFixed(0)}s`, chartX + chartW - padding.right - 35, chartY + chartH - 5);
  }

  ctx.restore();
}

function drawForces() {
  const centerX = CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4;
  const centerY = CANVAS_HEIGHT / 2;

  const scale = 80;
  const liftMag = state.coefficients.lift * scale;
  const dragMag = state.coefficients.drag * scale;

  ctx.lineWidth = 3;

  ctx.beginPath();
  ctx.moveTo(centerX, centerY);
  ctx.lineTo(centerX, centerY - liftMag);
  ctx.strokeStyle = '#00ff88';
  ctx.stroke();

  const arrowSize = 8;
  ctx.beginPath();
  ctx.moveTo(centerX, centerY - liftMag);
  ctx.lineTo(centerX - arrowSize, centerY - liftMag + arrowSize * 1.5);
  ctx.lineTo(centerX + arrowSize, centerY - liftMag + arrowSize * 1.5);
  ctx.closePath();
  ctx.fillStyle = '#00ff88';
  ctx.fill();

  ctx.fillStyle = '#00ff88';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText(`升力 L`, centerX + 12, centerY - liftMag / 2);

  ctx.beginPath();
  ctx.moveTo(centerX, centerY);
  ctx.lineTo(centerX + dragMag, centerY);
  ctx.strokeStyle = '#ff6644';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(centerX + dragMag, centerY);
  ctx.lineTo(centerX + dragMag - arrowSize * 1.5, centerY - arrowSize);
  ctx.lineTo(centerX + dragMag - arrowSize * 1.5, centerY + arrowSize);
  ctx.closePath();
  ctx.fillStyle = '#ff6644';
  ctx.fill();

  ctx.fillStyle = '#ff6644';
  ctx.fillText(`阻力 D`, centerX + dragMag / 2, centerY - 10);
}

function drawInfoPanel() {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  ctx.fillRect(16, 16, 200, 175);
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.3)';
  ctx.lineWidth = 1;
  ctx.strokeRect(16, 16, 200, 175);

  ctx.fillStyle = '#aabbdd';
  ctx.font = '12px sans-serif';
  ctx.fillText(`叶型: NACA ${NACA_PROFILE}`, 28, 38);
  ctx.fillText(`弦长: ${CHORD_LENGTH} m`, 28, 56);
  ctx.fillText(`攻角: ${state.angleOfAttack.toFixed(1)}°`, 28, 74);
  ctx.fillText(`风速: ${state.windSpeed.toFixed(1)} m/s`, 28, 92);
  ctx.fillText(`温度: ${state.temperature.toFixed(1)} °C`, 28, 110);
  ctx.fillText(`MVD: ${state.mvd.toFixed(0)} μm`, 28, 128);

  if (state.maxIceThickness > 0) {
    ctx.fillStyle = '#00d4ff';
    ctx.fillText(`最大冰厚: ${(state.maxIceThickness * 1000).toFixed(1)} mm`, 28, 170);
    ctx.fillText(`位置: ${(state.maxIceThicknessLocation * 100).toFixed(0)}% 弦长`, 28, 186);
  }

  drawIceTypeLabel();

  const icePercent = Math.min(100, state.iceMass * 1000);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  ctx.fillRect(16, CANVAS_HEIGHT - 50, 250, 34);
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.3)';
  ctx.strokeRect(16, CANVAS_HEIGHT - 50, 250, 34);

  ctx.fillStyle = '#aabbdd';
  ctx.font = '11px sans-serif';
  ctx.fillText('结冰程度:', 24, CANVAS_HEIGHT - 30);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.fillRect(85, CANVAS_HEIGHT - 38, 170, 12);

  const iceColor = state.iceType === ICE_TYPES.GLAZE ? '#ffaa44' :
    state.iceType === ICE_TYPES.MIXED ? '#cc88ff' :
    state.iceMass < 0.005 ? '#00ff88' :
    state.iceMass < 0.02 ? '#ffaa00' : '#ff4444';
  ctx.fillStyle = iceColor;
  ctx.fillRect(85, CANVAS_HEIGHT - 38, Math.min(170, icePercent * 1.7), 12);
}

function render() {
  ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  drawBackground();

  const centerX = CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4;
  const centerY = CANVAS_HEIGHT / 2;

  const airfoil = transformAirfoil(
    generateAirfoil(NACA_PROFILE, CHORD_LENGTH),
    state.angleOfAttack,
    centerX,
    centerY
  );

  state.airfoil = airfoil;

  let iceShape = null;
  if (state.iceMass > 0.001) {
    if (!state.multiphaseModel) {
      iceShape = generateIceShape(airfoil, state.iceMass, state.temperature, state.angleOfAttack, state.mvd, state.windSpeed);
      state.iceShape = iceShape.map(p => ({ x: p.x, y: p.y, upper: p.upper, xc: p.xc }));
    }
  }

  drawWaterFilm();
  drawAirfoil(airfoil, state.iceShape);
  drawDroplets();
  drawForces();
  drawSplashIndicators();
  drawIceGrowthCurve();
  drawAeroCurves();
}

function update(dt) {
  if (!state.running || state.paused) return;

  const scaledDt = dt * state.simSpeed;

  if (state.multiphaseModel) {
    const actualDt = state.multiphaseModel.step(scaledDt);
    
    const airfoil = transformAirfoil(
      generateAirfoil(NACA_PROFILE, CHORD_LENGTH),
      state.angleOfAttack,
      CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4,
      CANVAS_HEIGHT / 2
    );
    state.multiphaseModel.spawnDroplets(3, airfoil);
    
    state.simTime = state.multiphaseModel.time;
    state.multiphaseState = state.multiphaseModel.getCompleteState();
    
    state.iceMass = state.multiphaseState.ice.totalMass;
    state.iceType = state.multiphaseState.ice.iceType;
    state.maxIceThickness = state.multiphaseState.ice.maxThickness;
    state.maxIceThicknessLocation = state.multiphaseState.ice.maxThicknessLocation;
    state.iceThicknessDistribution = state.multiphaseState.ice.thicknessDistribution;
    state.hornIcePositions = state.multiphaseState.ice.hornIcePositions;
    state.waterFilmState = state.multiphaseState.waterFilm;
    state.coefficients.lift = state.multiphaseState.aerodynamics.lift;
    state.coefficients.drag = state.multiphaseState.aerodynamics.drag;
    state.icingRate = state.iceMass > 0.001 ? 
      (state.iceMass * 1000) / Math.max(state.simTime, 1) : 0;
    
    state.droplets = state.multiphaseModel.droplets || [];
    state.splashDroplets = state.multiphaseModel.splashDroplets || [];
    
    if (state.iceMass > 0.001) {
      const iceProfile = state.multiphaseModel.icePhase.getIceProfile(
        airfoil, state.angleOfAttack * Math.PI / 180
      );
      state.iceShape = iceProfile.map(p => ({
        x: p.x + CANVAS_WIDTH / 2 - CHORD_LENGTH * SCALE / 4,
        y: p.y + CANVAS_HEIGHT / 2,
        upper: p.upper,
        xc: p.xc
      }));
    }
    
  } else {
    updateDroplets(scaledDt);
    const iceAdded = calculateIcing(scaledDt);
    state.iceMass += iceAdded;
    state.icingRate = iceAdded / dt * 1000;
    state.simTime += scaledDt;
    state.iceType = determineIceType(state.temperature, state.mvd, state.windSpeed);
    state.coefficients = computeAerodynamics(
      state.iceMass, state.angleOfAttack, state.temperature,
      state.iceType, state.iceThicknessDistribution, state.maxIceThickness
    );
  }

  if (state.running && !state.paused) {
    const hist = state.aeroHistory;
    const ratio = state.coefficients.drag > 0 ? state.coefficients.lift / state.coefficients.drag : 0;
    hist.time.push(state.simTime);
    hist.lift.push(state.coefficients.lift);
    hist.drag.push(state.coefficients.drag);
    hist.ratio.push(ratio);
    hist.iceMass.push(state.iceMass);
    if (hist.time.length > hist.maxLength) {
      hist.time.shift(); hist.lift.shift(); hist.drag.shift();
      hist.ratio.shift(); hist.iceMass.shift();
    }
  }

  updateUI();
}

function updateUI() {
  document.getElementById('simTime').textContent = state.simTime.toFixed(1);
  document.getElementById('iceMass').textContent = state.iceMass.toFixed(4);
  document.getElementById('icingRate').textContent = state.icingRate.toFixed(2);
  document.getElementById('dropletCount').textContent = state.droplets.length;

  document.getElementById('liftValue').textContent = state.coefficients.lift.toFixed(3);
  document.getElementById('dragValue').textContent = state.coefficients.drag.toFixed(3);

  const ratio = state.coefficients.drag > 0 ? state.coefficients.lift / state.coefficients.drag : 0;
  document.getElementById('ratioValue').textContent = ratio.toFixed(2);

  document.getElementById('liftBar').style.width = `${Math.min(100, Math.abs(state.coefficients.lift) * 40)}%`;
  document.getElementById('dragBar').style.width = `${Math.min(100, state.coefficients.drag * 100)}%`;
  document.getElementById('ratioBar').style.width = `${Math.min(100, ratio * 5)}%`;

  const statusText = state.running
    ? (state.paused ? '已暂停' : '模拟中')
    : '就绪';
  document.getElementById('statusText').textContent = statusText;
}

function gameLoop(timestamp) {
  if (!state.lastFrameTime) state.lastFrameTime = timestamp;
  const dt = Math.min((timestamp - state.lastFrameTime) / 1000, 0.1);
  state.lastFrameTime = timestamp;

  update(dt);
  render();

  requestAnimationFrame(gameLoop);
}

function setupControls() {
  const controls = [
    { id: 'windSpeed', valueId: 'windSpeedValue', key: 'windSpeed', unit: ' m/s', decimals: 1 },
    { id: 'temperature', valueId: 'temperatureValue', key: 'temperature', unit: ' °C', decimals: 1 },
    { id: 'lwc', valueId: 'lwcValue', key: 'lwc', unit: ' g/m³', decimals: 2 },
    { id: 'mvd', valueId: 'mvdValue', key: 'mvd', unit: ' μm', decimals: 0 },
    { id: 'angleOfAttack', valueId: 'angleValue', key: 'angleOfAttack', unit: '°', decimals: 1 },
    { id: 'simSpeed', valueId: 'speedValue', key: 'simSpeed', unit: 'x', decimals: 1 }
  ];

  controls.forEach(c => {
    const slider = document.getElementById(c.id);
    const display = document.getElementById(c.valueId);
    slider.addEventListener('input', () => {
      state[c.key] = parseFloat(slider.value);
      display.textContent = state[c.key].toFixed(c.decimals);
      updateMultiphaseParameters();
    });
  });

  document.getElementById('startBtn').addEventListener('click', () => {
    if (!state.running) {
      state.running = true;
      state.paused = false;
      if (!state.multiphaseModel) {
        initMultiphaseModel();
      }
      saveWeatherParams();
    }
  });

  document.getElementById('pauseBtn').addEventListener('click', () => {
    state.paused = !state.paused;
  });

  document.getElementById('resetBtn').addEventListener('click', () => {
    state.running = false;
    state.paused = false;
    state.simTime = 0;
    state.iceMass = 0;
    state.droplets = [];
    state.splashDroplets = [];
    state.iceShape = null;
    state.iceThicknessDistribution = [];
    state.hornIcePositions = [];
    state.maxIceThickness = 0;
    state.maxIceThicknessLocation = 0;
    state.iceType = ICE_TYPES.RIME;
    state.coefficients = { lift: 0, drag: 0 };
    state.waterFilmState = null;
    state.multiphaseState = null;
    if (state.multiphaseModel) {
      state.multiphaseModel = null;
      initMultiphaseModel();
    }
    updateUI();
  });

  document.getElementById('saveSnapshotBtn').addEventListener('click', saveSnapshot);
  document.getElementById('loadSnapshotsBtn').addEventListener('click', showSnapshotModal);
  document.getElementById('closeModal').addEventListener('click', closeModal);
}

async function saveWeatherParams() {
  try {
    const response = await fetch('/api/weather', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        windSpeed: state.windSpeed,
        temperature: state.temperature,
        liquidWaterContent: state.lwc,
        medianVolumeDiameter: state.mvd
      })
    });
    const data = await response.json();
    state.currentWeatherId = data.id;
    document.getElementById('currentWeatherId').textContent = data.id;
  } catch (err) {
    console.error('保存气象参数失败:', err);
  }
}

async function saveSnapshot() {
  if (!state.iceShape) {
    alert('当前没有冰形数据可保存');
    return;
  }

  try {
    const flowFieldState = state.multiphaseState ? state.multiphaseState.flowField : {
      windSpeed: state.windSpeed,
      temperature: state.temperature,
      machNumber: state.windSpeed / 340,
      reynoldsNumber: 1.225 * state.windSpeed * 1.5 / 1.789e-5
    };

    const dropletPhaseState = state.multiphaseState ? state.multiphaseState.dropletPhase : {
      lwc: state.lwc,
      mvd: state.mvd,
      activeDroplets: state.droplets.length,
      splashDroplets: state.splashDroplets.length
    };

    const response = await fetch('/api/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        weatherId: state.currentWeatherId,
        simulationTime: state.simTime,
        iceShape: state.iceShape,
        liftCoefficient: state.coefficients.lift,
        dragCoefficient: state.coefficients.drag,
        iceMass: state.iceMass,
        iceType: state.iceType,
        maxIceThickness: state.maxIceThickness,
        maxIceThicknessLocation: state.maxIceThicknessLocation,
        iceThicknessDistribution: state.iceThicknessDistribution,
        hornIcePositions: state.hornIcePositions,
        waterFilmState: state.waterFilmState,
        flowFieldState,
        dropletPhaseState,
        multiphaseState: state.multiphaseState
      })
    });
    const data = await response.json();
    alert(`快照已保存! ID: ${data.id}`);
  } catch (err) {
    alert('保存快照失败: ' + err.message);
  }
}

async function showSnapshotModal() {
  const modal = document.getElementById('snapshotModal');
  const modalBody = document.getElementById('modalBody');
  modal.style.display = 'block';
  modalBody.innerHTML = '<div class="loading">加载中...</div>';

  try {
    const response = await fetch('/api/snapshot');
    const snapshots = await response.json();

    if (snapshots.length === 0) {
      modalBody.innerHTML = '<p style="text-align:center; padding:40px; color:#8899cc;">暂无快照数据</p>';
      return;
    }

    let html = '<table class="snapshot-table"><thead><tr>';
    html += '<th>ID</th><th>时间</th><th>模拟(s)</th><th>冰质量</th>';
    html += '<th>冰类型</th><th>最大冰厚</th><th>水膜厚</th><th>飞溅</th>';
    html += '<th>升力</th><th>阻力</th><th>操作</th></tr></thead><tbody>';

    snapshots.forEach(s => {
      const iceTypeNames = { rime: '霜冰', glaze: '明冰', mixed: '混合冰' };
      const iceTypeName = iceTypeNames[s.ice_type] || '-';
      const maxThicknessMm = s.max_ice_thickness ? (s.max_ice_thickness * 1000).toFixed(1) : '-';
      
      let filmThicknessMm = '-';
      if (s.water_film_state && s.water_film_state.averageThickness) {
        filmThicknessMm = (s.water_film_state.averageThickness * 1000).toFixed(2);
      } else if (s.water_film_state && s.water_film_state.thickness) {
        filmThicknessMm = (s.water_film_state.thickness * 1000).toFixed(2);
      }
      
      let splashCount = '-';
      if (s.droplet_phase_state && s.droplet_phase_state.splashDroplets != null) {
        splashCount = s.droplet_phase_state.splashDroplets;
      }

      html += `<tr>
        <td>${s.id}</td>
        <td>${s.timestamp}</td>
        <td>${s.simulation_time.toFixed(1)}</td>
        <td>${s.ice_mass.toFixed(4)}</td>
        <td>${iceTypeName}</td>
        <td>${maxThicknessMm}mm</td>
        <td>${filmThicknessMm}mm</td>
        <td>${splashCount}</td>
        <td>${s.lift_coefficient.toFixed(3)}</td>
        <td>${s.drag_coefficient.toFixed(3)}</td>
        <td>
          <button class="view-btn" onclick="loadSnapshot(${s.id})">加载</button>
          <button class="del-btn" onclick="deleteSnapshot(${s.id})">删除</button>
        </td>
      </tr>`;
    });

    html += '</tbody></table>';
    modalBody.innerHTML = html;
  } catch (err) {
    modalBody.innerHTML = `<p style="color:#ff6644;">加载失败: ${err.message}</p>`;
  }
}

function closeModal() {
  document.getElementById('snapshotModal').style.display = 'none';
}

async function loadSnapshot(id) {
  try {
    const response = await fetch(`/api/snapshot/${id}`);
    const snapshot = await response.json();

    state.iceShape = snapshot.ice_shape;
    state.iceMass = snapshot.ice_mass;
    state.simTime = snapshot.simulation_time;
    state.coefficients = {
      lift: snapshot.lift_coefficient,
      drag: snapshot.drag_coefficient
    };

    if (snapshot.ice_type) state.iceType = snapshot.ice_type;
    if (snapshot.max_ice_thickness) state.maxIceThickness = snapshot.max_ice_thickness;
    if (snapshot.max_ice_thickness_location) state.maxIceThicknessLocation = snapshot.max_ice_thickness_location;
    if (snapshot.ice_thickness_distribution) state.iceThicknessDistribution = snapshot.ice_thickness_distribution;
    if (snapshot.horn_ice_positions) state.hornIcePositions = snapshot.horn_ice_positions;
    if (snapshot.water_film_state) state.waterFilmState = snapshot.water_film_state;
    if (snapshot.flow_field_state) state.flowFieldState = snapshot.flow_field_state;
    if (snapshot.droplet_phase_state) state.dropletPhaseState = snapshot.droplet_phase_state;
    if (snapshot.multiphase_state) state.multiphaseState = snapshot.multiphase_state;

    if (state.multiphaseModel) {
      state.multiphaseModel.time = state.simTime;
      if (state.multiphaseModel.icePhase) {
        state.multiphaseModel.icePhase.totalMass = state.iceMass;
        state.multiphaseModel.icePhase.iceType = state.iceType;
        state.multiphaseModel.icePhase.maxThickness = state.maxIceThickness;
        state.multiphaseModel.icePhase.maxThicknessLocation = state.maxIceThicknessLocation;
        state.multiphaseModel.icePhase.hornIcePositions = [...state.hornIcePositions];
      }
    }

    if (snapshot.wind_speed != null) state.windSpeed = snapshot.wind_speed;
    if (snapshot.temperature != null) state.temperature = snapshot.temperature;

    if (snapshot.flow_field_state) {
      if (snapshot.flow_field_state.windSpeed) state.windSpeed = snapshot.flow_field_state.windSpeed;
      if (snapshot.flow_field_state.temperature) state.temperature = snapshot.flow_field_state.temperature;
    }
    if (snapshot.droplet_phase_state) {
      if (snapshot.droplet_phase_state.lwc) state.lwc = snapshot.droplet_phase_state.lwc;
      if (snapshot.droplet_phase_state.mvd) state.mvd = snapshot.droplet_phase_state.mvd;
    }

    document.getElementById('windSpeed').value = state.windSpeed;
    document.getElementById('windSpeedValue').textContent = state.windSpeed.toFixed(1);
    document.getElementById('temperature').value = state.temperature;
    document.getElementById('temperatureValue').textContent = state.temperature.toFixed(1);
    document.getElementById('lwc').value = state.lwc;
    document.getElementById('lwcValue').textContent = state.lwc.toFixed(2);
    document.getElementById('mvd').value = state.mvd;
    document.getElementById('mvdValue').textContent = state.mvd.toFixed(0);

    updateMultiphaseParameters();

    closeModal();
    updateUI();
    
    alert(`快照 ${id} 已加载!\n冰类型: ${state.iceType}\n最大冰厚: ${(state.maxIceThickness * 1000).toFixed(1)} mm`);
  } catch (err) {
    alert('加载快照失败: ' + err.message);
  }
}

async function deleteSnapshot(id) {
  if (!confirm('确定要删除此快照吗?')) return;

  try {
    await fetch(`/api/snapshot/${id}`, { method: 'DELETE' });
    showSnapshotModal();
  } catch (err) {
    alert('删除失败: ' + err.message);
  }
}

window.loadSnapshot = loadSnapshot;
window.deleteSnapshot = deleteSnapshot;

function init() {
  setupControls();
  initMultiphaseModel();
  requestAnimationFrame(gameLoop);
  updateUI();
  console.log('🚀 风力机叶片结冰模拟 - 多相流版本已就绪');
}

init();
