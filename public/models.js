const ICE_TYPES = {
  RIME: 'rime',
  GLAZE: 'glaze',
  MIXED: 'mixed'
};

function determineIceType(temperature, mvd, windSpeed) {
  const tempFactor = Math.max(0, Math.min(1, (temperature + 20) / 25));
  const sizeFactor = Math.max(0, Math.min(1, (mvd - 5) / 45));
  const windFactor = Math.max(0, Math.min(1, (windSpeed - 5) / 25));

  const glazeScore = tempFactor * 0.6 + sizeFactor * 0.3 + windFactor * 0.1;

  if (glazeScore > 0.6) {
    return ICE_TYPES.GLAZE;
  } else if (glazeScore > 0.4) {
    return ICE_TYPES.MIXED;
  } else {
    return ICE_TYPES.RIME;
  }
}

function calculateWaterFilmFlow(impingementRate, windSpeed, temperature) {
  const shearStress = 0.5 * 1.225 * windSpeed * windSpeed * 0.005;
  const surfaceTension = 0.072 * (1 + (temperature - 20) * 0.002);
  const filmThickness = Math.cbrt((3 * impingementRate * 0.001 * surfaceTension) / (shearStress * 1000));

  const flowVelocity = (shearStress * filmThickness * filmThickness) / (3 * 0.000001789 * 1000);

  return {
    thickness: Math.min(filmThickness, 0.005),
    flowVelocity: flowVelocity,
    runbackFraction: Math.min(flowVelocity / 10, 0.4)
  };
}

function calculateIcing(dt, windSpeed, temperature, lwc, mvd, chordLength, iceType, waterFilmState) {
  if (temperature >= 0) return 0;

  const collectionEfficiency = 0.3 + (windSpeed / 30) * 0.4;
  const lwcKg = lwc / 1000;
  const freezingFraction = Math.min(1, Math.abs(temperature) / 10);

  let massRate = collectionEfficiency * lwcKg * windSpeed * chordLength * 0.1 * freezingFraction;

  if (iceType === ICE_TYPES.GLAZE) {
    const waterFilm = waterFilmState || { runbackFraction: 0 };
    massRate *= (1 - waterFilm.runbackFraction * 0.3);
  }

  if (windSpeed > 15) {
    massRate *= 1 + (windSpeed - 15) * 0.02;
  }

  return massRate * dt;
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ICE_TYPES,
    determineIceType,
    calculateWaterFilmFlow,
    calculateIcing,
    computeAerodynamics
  };
}
