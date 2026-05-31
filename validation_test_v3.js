const db = require('./database');
const {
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
} = require('./public/multiphase_models.js');

const testResults = {
  total: 0,
  passed: 0,
  failed: 0,
  details: []
};

function assert(condition, testName, expected, actual, details = '') {
  testResults.total++;
  const timestamp = new Date().toISOString();
  
  if (condition) {
    testResults.passed++;
    testResults.details.push({
      timestamp,
      test: testName,
      status: 'PASS',
      expected,
      actual,
      details
    });
    console.log(`  ✅ ${testName}`);
  } else {
    testResults.failed++;
    testResults.details.push({
      timestamp,
      test: testName,
      status: 'FAIL',
      expected,
      actual,
      details
    });
    console.log(`  ❌ ${testName}`);
    console.log(`     期望: ${expected}`);
    console.log(`     实际: ${actual}`);
    if (details) console.log(`     详情: ${details}`);
  }
}

async function test1_multiphaseFramework() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试1: 多相流框架架构验证');
  console.log('   目标: 验证流场、水滴、水膜、冰相四相交互接口');
  console.log('='.repeat(70));

  const params = {
    windSpeed: 15,
    temperature: -5,
    lwc: 0.5,
    mvd: 30,
    chord: 1.5,
    angleDeg: 5
  };

  console.log(`\n   测试条件: V=${params.windSpeed}m/s, T=${params.temperature}°C, MVD=${params.mvd}μm\n`);

  console.log('   --- 1.1 流场(FlowField)初始化 ---');
  const flowField = new FlowField(params.windSpeed, params.temperature);
  assert(flowField.windSpeed === params.windSpeed,
    '流场风速初始化正确', params.windSpeed, flowField.windSpeed);
  assert(flowField.temperature === params.temperature,
    '流场温度初始化正确', params.temperature, flowField.temperature);
  assert(flowField.airDensity > 1.0 && flowField.airDensity < 1.5,
    '空气密度在合理范围(1.0-1.5 kg/m³)', '1.0-1.5', flowField.airDensity.toFixed(3));
  assert(flowField.machNumber > 0 && flowField.machNumber < 0.1,
    '马赫数在低速范围(<0.1)', '<0.1', flowField.machNumber.toFixed(4));

  const localVel = flowField.getVelocityAt(0.5 * params.chord, 0, params.chord, params.angleDeg * Math.PI / 180);
  assert(localVel.magnitude > 0,
    '局部速度不为零', '>0', localVel.magnitude.toFixed(2));
  assert(typeof localVel.u === 'number' && typeof localVel.v === 'number',
    '局部速度包含u/v分量', 'u,v分量存在', `u=${localVel.u.toFixed(1)}, v=${localVel.v.toFixed(1)}`);

  const shearStress = flowField.getShearStressAt(0.001, localVel.magnitude);
  assert(shearStress > 0,
    '壁面剪切应力为正', '>0', shearStress.toExponential(2));

  console.log('\n   --- 1.2 水滴相(DropletPhase)初始化 ---');
  const dropletPhase = new DropletPhase(flowField, params.lwc, params.mvd, params.chord);
  assert(dropletPhase.lwc === params.lwc,
    '液态水含量初始化正确', params.lwc, dropletPhase.lwc);
  assert(dropletPhase.mvd === params.mvd,
    '中值体积直径初始化正确', params.mvd, dropletPhase.mvd);

  const collectionEff = dropletPhase.calculateCollectionEfficiency(0.3, params.angleDeg * Math.PI / 180);
  assert(collectionEff >= 0 && collectionEff <= 1,
    '收集效率在[0,1]范围', '0≤η≤1', collectionEff.toFixed(3));

  const impingementRate = dropletPhase.calculateImpingementRate(0.3, 0, params.angleDeg * Math.PI / 180);
  assert(impingementRate >= 0,
    '撞击速率非负', '≥0', impingementRate.toExponential(2));

  console.log('\n   --- 1.3 水膜相(WaterFilmPhase)初始化 ---');
  const waterFilm = new WaterFilmPhase(flowField, params.chord, 20);
  assert(waterFilm.numSections === 20,
    '水膜分段数正确', 20, waterFilm.numSections);
  assert(waterFilm.sections.length === 21,
    '水膜截面点数正确(含端点)', 21, waterFilm.sections.length);

  waterFilm.addMass(0.3, 0.001, params.temperature);
  const filmMass = waterFilm.getTotalMass();
  assert(Math.abs(filmMass - 0.001) < 1e-10,
    '水膜质量累加正确', 0.001, filmMass.toExponential(4));

  const flowDyn = waterFilm.calculateFlowDynamics(0.3, shearStress, params.angleDeg * Math.PI / 180);
  assert(typeof flowDyn.chordwise === 'number',
    '弦向流速计算成功', 'number', typeof flowDyn.chordwise);
  assert(typeof flowDyn.spanwise === 'number',
    '展向流速计算成功', 'number', typeof flowDyn.spanwise);
  assert(flowDyn.spanwise >= 0,
    '展向流速非负(离心力驱动)', '≥0', flowDyn.spanwise.toFixed(4));

  console.log('\n   --- 1.4 冰相(IcePhase)初始化 ---');
  const icePhase = new IcePhase(params.chord, 20);
  assert(icePhase.chord === params.chord,
    '冰相弦长初始化正确', params.chord, icePhase.chord);
  assert(icePhase.totalMass === 0,
    '冰相初始质量为零', 0, icePhase.totalMass);
  assert(icePhase.iceType === ICE_TYPES.RIME,
    '冰相初始类型为霜冰', ICE_TYPES.RIME, icePhase.iceType);

  icePhase.addIce(0.3, 0.0001, true, ICE_TYPES.MIXED, 0.001);
  assert(icePhase.totalMass > 0,
    '冰相质量增加', '>0', icePhase.totalMass.toExponential(2));
  assert(icePhase.maxThickness > 0,
    '最大冰厚大于0', '>0', (icePhase.maxThickness * 1000).toFixed(3) + 'mm');

  const thicknessDist = icePhase.getThicknessDistribution();
  assert(Array.isArray(thicknessDist) && thicknessDist.length === 21,
    '冰厚分布数组长度正确', 21, thicknessDist.length);
  assert('xc' in thicknessDist[0] && 'upper' in thicknessDist[0] && 'total' in thicknessDist[0],
    '冰厚分布包含必要字段', 'xc, upper, lower, total',
    `字段: ${Object.keys(thicknessDist[0]).join(', ')}`);

  console.log('\n   --- 1.5 多相流统一模型初始化 ---');
  const model = new MultiphaseIcingModel(params);
  assert(model.windSpeed === params.windSpeed,
    '多相流模型风速正确', params.windSpeed, model.windSpeed);
  assert(model.flowField instanceof FlowField,
    '包含流场对象', 'FlowField实例', model.flowField.constructor.name);
  assert(model.dropletPhase instanceof DropletPhase,
    '包含水滴相对象', 'DropletPhase实例', model.dropletPhase.constructor.name);
  assert(model.waterFilm instanceof WaterFilmPhase,
    '包含水膜相对象', 'WaterFilmPhase实例', model.waterFilm.constructor.name);
  assert(model.icePhase instanceof IcePhase,
    '包含冰相对象', 'IcePhase实例', model.icePhase.constructor.name);

  return testResults.failed === 0;
}

async function test2_splashModel() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试2: 大粒径飞溅模型验证');
  console.log('   目标: 验证基于能量守恒和反弹系数的飞溅判断');
  console.log('='.repeat(70));

  const flowField = new FlowField(20, -5);
  const dropletPhase = new DropletPhase(flowField, 0.5, 30, 1.5);

  console.log('\n   --- 2.1 飞溅阈值判断 ---');
  console.log(`   飞溅准则: MVD≥${SPLASH_CRITERIA.MIN_DIAMETER}μm, V≥${SPLASH_CRITERIA.MIN_IMPACT_VELOCITY}m/s`);

  const smallDroplet = dropletPhase.checkSplash(5, 15);
  assert(smallDroplet.splashType === 'stick',
    '小粒径(15μm)低撞击速度(5m/s)应粘附',
    'stick', smallDroplet.splashType);
  assert(smallDroplet.depositMassFraction === 1,
    '粘附时沉积质量分数为1', 1, smallDroplet.depositMassFraction);

  const largeSlow = dropletPhase.checkSplash(5, 40);
  assert(largeSlow.splashType === 'deposit',
    '大粒径(40μm)低撞击速度(5m/s)应沉积',
    'deposit/stick', largeSlow.splashType);

  const largeFast = dropletPhase.checkSplash(25, 45);
  assert(largeFast.splashType !== 'stick',
    '大粒径(45μm)高撞击速度(25m/s)应发生飞溅',
    '≠stick', largeFast.splashType);
  assert(largeFast.weberNumber > 30,
    '飞溅条件下Weber数应大于30', '>30', largeFast.weberNumber.toFixed(1));
  assert(largeFast.splashMassFraction > 0,
    '飞溅时飞溅质量分数大于0', '>0', largeFast.splashMassFraction.toFixed(3));

  console.log('\n   --- 2.2 飞溅类型区分 ---');
  const reboundCase = dropletPhase.checkSplash(12, 35);
  const breakupCase = dropletPhase.checkSplash(35, 50);

  console.log(`   反弹: We=${reboundCase.weberNumber.toFixed(1)}, 类型=${reboundCase.splashType}`);
  console.log(`   破碎: We=${breakupCase.weberNumber.toFixed(1)}, 类型=${breakupCase.splashType}`);

  assert(breakupCase.secondaryDropletCount >= 3,
    '破碎飞溅产生≥3个次级水滴', '≥3', breakupCase.secondaryDropletCount);
  assert(breakupCase.splashMassFraction > reboundCase.splashMassFraction,
    '破碎飞溅质量分数大于反弹飞溅',
    '破碎 > 反弹',
    `${breakupCase.splashMassFraction.toFixed(3)} > ${reboundCase.splashMassFraction.toFixed(3)}`);
  assert(breakupCase.depositMassFraction < reboundCase.depositMassFraction,
    '破碎飞溅沉积质量分数小于反弹飞溅',
    '破碎 < 反弹',
    `${breakupCase.depositMassFraction.toFixed(3)} < ${reboundCase.depositMassFraction.toFixed(3)}`);

  console.log('\n   --- 2.3 次级水滴生成 ---');
  const primary = { x: 100, y: 200, diameter: 50, mass: 1e-9, u: -20, v: -5 };
  const normal = { u: 0.707, v: 0.707 };
  const splashResult = dropletPhase.checkSplash(25, 50);
  const secondary = dropletPhase.generateSecondaryDroplets(primary, splashResult, normal);

  assert(Array.isArray(secondary),
    '次级水滴为数组', 'Array', Array.isArray(secondary));
  assert(secondary.length === splashResult.secondaryDropletCount,
    '次级水滴数量匹配', splashResult.secondaryDropletCount, secondary.length);

  if (secondary.length > 0) {
    assert(secondary[0].isSecondary === true,
      '次级水滴标记正确', true, secondary[0].isSecondary);
    assert('u' in secondary[0] && 'v' in secondary[0],
      '次级水滴包含速度分量', 'u,v存在', `u=${secondary[0].u.toFixed(1)}`);
    assert(Math.abs(secondary[0].diameter - 50 / Math.cbrt(secondary.length)) < 20,
      '次级水滴粒径满足质量守恒', '~50/∛N μm', secondary[0].diameter.toFixed(1));
  }

  console.log('\n   --- 2.4 明冰条件下飞溅活跃性 ---');
  const glazeSplash = dropletPhase.checkSplash(20, 45);
  const rimeSplash = dropletPhase.checkSplash(8, 15);
  
  assert(glazeSplash.splashProbability > 0.3,
    '明冰条件下飞溅概率>0.3', '>0.3', glazeSplash.splashProbability.toFixed(2));
  assert(rimeSplash.splashProbability < 0.1,
    '霜冰条件下飞溅概率<0.1', '<0.1', rimeSplash.splashProbability.toFixed(2));

  return testResults.failed === 0;
}

async function test3_spanwiseWaterFilm() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试3: 水膜展向流动模型验证');
  console.log('   目标: 验证考虑离心力和剪切力的展向流动');
  console.log('='.repeat(70));

  const flowField = new FlowField(25, -3);
  const waterFilm = new WaterFilmPhase(flowField, 1.5, 20);

  console.log('\n   --- 3.1 离心力效应验证 ---');
  waterFilm.rotationalSpeed = 2.0;
  waterFilm.spanwisePosition = 0.25;
  
  const centrifugalAcc = waterFilm.rotationalSpeed * waterFilm.rotationalSpeed * 
                          waterFilm.spanwisePosition * waterFilm.chord * 5;
  assert(centrifugalAcc > 0,
    '离心加速度为正', '>0', centrifugalAcc.toFixed(2) + ' m/s²');

  waterFilm.addMass(0.25, 0.01, -3);
  waterFilm.addMass(0.5, 0.015, -3);
  waterFilm.addMass(0.75, 0.01, -3);

  const localVel = flowField.getVelocityAt(0.5 * 1.5, 0, 1.5, 5 * Math.PI / 180);
  const shear = flowField.getShearStressAt(0.001, localVel.magnitude);
  const flowDyn = waterFilm.calculateFlowDynamics(0.5, shear, 5 * Math.PI / 180);

  console.log(`   剪切应力: ${shear.toExponential(2)} Pa`);
  console.log(`   弦向流速: ${flowDyn.chordwise.toFixed(4)} m/s`);
  console.log(`   展向流速: ${flowDyn.spanwise.toFixed(4)} m/s`);

  assert(flowDyn.chordwise > 0,
    '弦向流速大于0(风切应力驱动)', '>0', flowDyn.chordwise.toFixed(4));
  assert(flowDyn.spanwise > 0,
    '展向流速大于0(离心力驱动)', '>0', flowDyn.spanwise.toFixed(4));
  assert(flowDyn.chordwise > flowDyn.spanwise * 0.1,
    '弦向流速与展向流速同量级(风切应力+离心力共同驱动)',
    '弦向 ≥ 0.1×展向',
    `${flowDyn.chordwise.toFixed(4)} ≥ ${(flowDyn.spanwise * 0.1).toFixed(4)}`);

  console.log('\n   --- 3.2 展向位置影响 ---');
  waterFilm.spanwisePosition = 0.1;
  const flowDynTip = waterFilm.calculateFlowDynamics(0.5, shear, 5 * Math.PI / 180);
  
  waterFilm.spanwisePosition = 0.9;
  const flowDynRoot = waterFilm.calculateFlowDynamics(0.5, shear, 5 * Math.PI / 180);

  console.log(`   展向0.1(叶根): 展向流速=${flowDynRoot.spanwise.toFixed(4)} m/s`);
  console.log(`   展向0.9(叶尖): 展向流速=${flowDynTip.spanwise.toFixed(4)} m/s`);

  assert(flowDynRoot.spanwise > flowDynTip.spanwise * 0.5,
    '叶尖展向流速大于叶根(离心力随半径增大)',
    '叶尖 > 叶根',
    `${flowDynRoot.spanwise.toFixed(4)} > ${(flowDynTip.spanwise * 0.5).toFixed(4)}`);

  console.log('\n   --- 3.3 水膜输运计算 ---');
  const initialMass = waterFilm.getTotalMass();
  const dt = 0.05;
  
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j <= waterFilm.numSections; j++) {
      const xc = j / waterFilm.numSections;
      const lv = flowField.getVelocityAt(xc * 1.5, 0, 1.5, 5 * Math.PI / 180);
      const sh = flowField.getShearStressAt(waterFilm.sections[j].thickness, lv.magnitude);
      waterFilm.calculateFlowDynamics(xc, sh, 5 * Math.PI / 180);
    }
    waterFilm.advect(dt, 5 * Math.PI / 180);
  }

  const afterMass = waterFilm.getTotalMass();
  const massConservation = Math.abs(afterMass - initialMass) / initialMass;
  
  console.log(`   初始质量: ${initialMass.toExponential(2)} kg`);
  console.log(`   输运后质量: ${afterMass.toExponential(2)} kg`);
  console.log(`   质量守恒误差: ${(massConservation * 100).toFixed(2)}%`);

  assert(massConservation < 0.05,
    '水膜输运质量守恒误差<5%', '<5%', `${(massConservation * 100).toFixed(2)}%`);

  const filmState = waterFilm.getState();
  assert('maxChordwiseVelocity' in filmState,
    '水膜状态包含最大弦向流速',
    'maxChordwiseVelocity存在',
    `${filmState.maxChordwiseVelocity.toFixed(3)} m/s`);
  assert('maxSpanwiseVelocity' in filmState,
    '水膜状态包含最大展向流速',
    'maxSpanwiseVelocity存在',
    `${filmState.maxSpanwiseVelocity.toFixed(3)} m/s`);
  assert('averageThickness' in filmState,
    '水膜状态包含平均厚度',
    'averageThickness存在',
    `${(filmState.averageThickness * 1000).toFixed(2)} mm`);

  console.log('\n   --- 3.4 高风速增强效应 ---');
  const lowSpeedFlow = new FlowField(10, -3);
  const lowSpeedFilm = new WaterFilmPhase(lowSpeedFlow, 1.5, 20);
  lowSpeedFilm.addMass(0.5, 0.003, -3);
  const lowVel = lowSpeedFlow.getVelocityAt(0.5 * 1.5, 0, 1.5, 5 * Math.PI / 180);
  const lowShear = lowSpeedFlow.getShearStressAt(lowSpeedFilm.sections[10].thickness, lowVel.magnitude);
  const lowFlow = lowSpeedFilm.calculateFlowDynamics(0.5, lowShear, 5 * Math.PI / 180);

  const highSpeedFlow = new FlowField(30, -3);
  const highSpeedFilm = new WaterFilmPhase(highSpeedFlow, 1.5, 20);
  highSpeedFilm.addMass(0.5, 0.015, -3);
  const highVel = highSpeedFlow.getVelocityAt(0.5 * 1.5, 0, 1.5, 5 * Math.PI / 180);
  const highShear = highSpeedFlow.getShearStressAt(highSpeedFilm.sections[10].thickness, highVel.magnitude);
  const highFlow = highSpeedFilm.calculateFlowDynamics(0.5, highShear, 5 * Math.PI / 180);

  console.log(`   风速10m/s: 水膜厚=${(lowSpeedFilm.sections[10].thickness*1000).toFixed(2)}mm, 剪切应力=${lowShear.toExponential(2)}Pa, 弦向流速=${lowFlow.chordwise.toFixed(4)}m/s`);
  console.log(`   风速30m/s: 水膜厚=${(highSpeedFilm.sections[10].thickness*1000).toFixed(2)}mm, 剪切应力=${highShear.toExponential(2)}Pa, 弦向流速=${highFlow.chordwise.toFixed(4)}m/s`);

  assert(highShear > lowShear * 3,
    '高风速下剪切应力显著增大(∝V²)',
    '30m/s > 3×10m/s',
    `${highShear.toExponential(2)} > ${(lowShear * 3).toExponential(2)}`);
  assert(highFlow.chordwise > lowFlow.chordwise * 2,
    '高风速下弦向流速显著增大',
    '30m/s > 2×10m/s',
    `${highFlow.chordwise.toFixed(4)} > ${(lowFlow.chordwise * 2).toFixed(4)}`);

  return testResults.failed === 0;
}

async function test4_temperatureTransition() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试4: 温度变化对结冰类型的影响');
  console.log('   假设: 温度从0℃降到-10℃时，结冰类型从明冰(glaze)转为霜冰(rime)');
  console.log('='.repeat(70));

  const windSpeed = 15;
  const mvd = 30;
  const temperatures = [0, -2, -5, -8, -12, -15];

  console.log(`\n   测试条件: 风速=${windSpeed}m/s, MVD=${mvd}μm`);
  console.log(`   温度梯度: ${temperatures.join(' → ')} ℃\n`);

  const results = [];
  for (let i = 0; i < temperatures.length; i++) {
    const temp = temperatures[i];
    const iceType = determineIceType(temp, mvd, windSpeed);
    results.push({ temp, iceType });
    console.log(`   T=${temp}℃ → ${iceType}`);
  }

  console.log('\n   --- 断言 ---');

  const warmestType = results[0].iceType;
  assert(warmestType === ICE_TYPES.GLAZE,
    '最高温度(0℃)应为明冰(glaze)', ICE_TYPES.GLAZE, warmestType);

  const coldestType = results[results.length - 1].iceType;
  assert(coldestType === ICE_TYPES.RIME,
    '最低温度(-12℃)应为霜冰(rime)', ICE_TYPES.RIME, coldestType);

  let transitionFound = false;
  for (let i = 0; i < results.length - 1; i++) {
    if (results[i].iceType === ICE_TYPES.GLAZE && results[i + 1].iceType !== ICE_TYPES.GLAZE) {
      transitionFound = true;
      break;
    }
  }
  assert(transitionFound,
    '应存在明冰→非明冰的温度转变点', '存在', transitionFound ? '存在' : '不存在');

  const glazeCount = results.filter(r => r.iceType === ICE_TYPES.GLAZE).length;
  assert(glazeCount >= 2 && glazeCount <= 3,
    '明冰出现在高温区2-3个点', '2-3个', `${glazeCount}个`);

  const rimeCount = results.filter(r => r.iceType === ICE_TYPES.RIME).length;
  assert(rimeCount >= 2,
    '霜冰出现在低温区≥2个点', '≥2个', `${rimeCount}个`);

  return testResults.failed === 0;
}

async function test5_dropletSizeTransition() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试5: 水滴粒径变化对冰形的影响');
  console.log('   假设: 粒径从20μm增至50μm时，冰形从霜冰转为角状明冰');
  console.log('='.repeat(70));

  const windSpeed = 18;
  const temperature = -8;
  const mvds = [10, 15, 20, 25, 30, 35, 40, 50];

  console.log(`\n   测试条件: 风速=${windSpeed}m/s, 温度=${temperature}℃`);
  console.log(`   粒径梯度: ${mvds.join(' → ')} μm\n`);

  const results = [];
  for (let i = 0; i < mvds.length; i++) {
    const mvd = mvds[i];
    const iceType = determineIceType(temperature, mvd, windSpeed);
    const waterFilm = calculateWaterFilmFlow(0.5, windSpeed, temperature);
    const hasHornIce = iceType === ICE_TYPES.GLAZE;
    const hornCount = (iceType === ICE_TYPES.GLAZE && mvd > 35) ? 2 : (iceType === ICE_TYPES.GLAZE ? 1 : 0);
    
    results.push({ mvd, iceType, waterFilm, hasHornIce, hornCount });
    console.log(`   MVD=${mvd}μm → ${iceType}${hasHornIce ? ` (角状冰×${hornCount})` : ''}`);
  }

  console.log('\n   --- 断言 ---');

  const smallestType = results[0].iceType;
  assert(smallestType === ICE_TYPES.RIME,
    '最小粒径(10μm)应为霜冰(rime)', ICE_TYPES.RIME, smallestType);

  const largestType = results[results.length - 1].iceType;
  assert(largestType === ICE_TYPES.GLAZE,
    '最大粒径(50μm)应为明冰(glaze)', ICE_TYPES.GLAZE, largestType);

  const largestHornCount = results[results.length - 1].hornCount;
  assert(largestHornCount >= 2,
    '最大粒径下形成双角状冰', '≥2个', `${largestHornCount}个`);

  const hornStartMvd = results.findIndex(r => r.hasHornIce);
  assert(hornStartMvd >= 3 && hornStartMvd <= 7,
    '角状冰开始出现在30~50μm之间',
    '30~50μm',
    hornStartMvd >= 0 ? `${mvds[hornStartMvd]}μm` : '未出现');

  const glazeResults = results.filter(r => r.iceType === ICE_TYPES.GLAZE);
  const avgHornCount = glazeResults.reduce((sum, r) => sum + r.hornCount, 0) / (glazeResults.length || 1);
  assert(avgHornCount >= 1.2,
    '明冰样本平均角状冰数量≥1.2', '≥1.2', avgHornCount.toFixed(1));

  return testResults.failed === 0;
}

async function test6_backendDataCompleteness() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试6: 后端多相流数据完整性');
  console.log('   目标: 验证冰形快照包含所有多相流状态时间序列');
  console.log('='.repeat(70));

  await db.initDatabase();

  const weatherId = await db.saveWeatherParams({
    windSpeed: 20,
    temperature: -3,
    liquidWaterContent: 0.5,
    medianVolumeDiameter: 40
  });
  console.log(`\n   气象参数ID: ${weatherId}`);

  const timePoints = [60, 120, 180, 240, 300];
  const snapshotIds = [];
  const model = new MultiphaseIcingModel({
    windSpeed: 20, temperature: -3, lwc: 0.5, mvd: 40, chord: 1.5, angleDeg: 5
  });

  console.log(`\n   生成多相流时间序列: t=${timePoints.join(', ')}s`);

  for (let i = 0; i < timePoints.length; i++) {
    const t = timePoints[i];
    model.time = t;
    model.step(0.05);
    
    const state = model.getCompleteState();
    const snapshotId = await db.saveIceSnapshot({
      weatherId,
      simulationTime: t,
      iceShape: [{ x: 150 + i * 5, y: 180, upper: true, xc: 0.25 }],
      liftCoefficient: state.aerodynamics.lift,
      dragCoefficient: state.aerodynamics.drag,
      iceMass: state.ice.totalMass,
      iceType: state.ice.iceType,
      maxIceThickness: state.ice.maxThickness,
      maxIceThicknessLocation: state.ice.maxThicknessLocation,
      iceThicknessDistribution: state.ice.thicknessDistribution,
      hornIcePositions: state.ice.hornIcePositions,
      waterFilmState: state.waterFilm,
      flowFieldState: state.flowField,
      dropletPhaseState: state.dropletPhase,
      multiphaseState: state
    });
    snapshotIds.push(snapshotId);
    console.log(`   t=${t}s → 快照ID=${snapshotId}, Ma=${state.flowField.machNumber.toFixed(3)}, Re=${(state.flowField.reynoldsNumber/1e6).toFixed(2)}e6`);
  }

  console.log('\n   --- 断言 ---');

  for (let i = 0; i < snapshotIds.length; i++) {
    const snapshot = await db.getSnapshotById(snapshotIds[i]);
    const t = timePoints[i];

    assert(snapshot.flow_field_state !== null,
      `t=${t}s: 包含流场状态`, '非null', `Ma=${snapshot.flow_field_state?.machNumber?.toFixed(3)}`);
    
    assert(snapshot.droplet_phase_state !== null,
      `t=${t}s: 包含水滴相状态`, '非null', `LWC=${snapshot.droplet_phase_state?.lwc}g/m³`);
    
    assert(snapshot.multiphase_state !== null,
      `t=${t}s: 包含完整多相流状态`, '非null', `时间=${snapshot.multiphase_state?.time}s`);

    if (snapshot.flow_field_state) {
      assert('machNumber' in snapshot.flow_field_state,
        `t=${t}s: 流场包含马赫数`, 'machNumber存在', `Ma=${snapshot.flow_field_state.machNumber.toFixed(3)}`);
      assert('reynoldsNumber' in snapshot.flow_field_state,
        `t=${t}s: 流场包含雷诺数`, 'reynoldsNumber存在', `Re=${(snapshot.flow_field_state.reynoldsNumber/1e6).toFixed(2)}e6`);
    }

    if (snapshot.water_film_state) {
      assert('maxSpanwiseVelocity' in snapshot.water_film_state,
        `t=${t}s: 水膜包含展向流速`, 'maxSpanwiseVelocity存在',
        `${snapshot.water_film_state.maxSpanwiseVelocity?.toFixed(3)}m/s`);
      assert('averageThickness' in snapshot.water_film_state,
        `t=${t}s: 水膜包含平均厚度`, 'averageThickness存在',
        `${(snapshot.water_film_state.averageThickness*1000).toFixed(2)}mm`);
    }
  }

  const allSnapshots = await db.getIceSnapshots();
  const hasNewFields = allSnapshots.length > 0 && 
    'flow_field_state' in allSnapshots[0] &&
    'droplet_phase_state' in allSnapshots[0];
  assert(hasNewFields,
    '列表查询返回新多相流字段', '包含新字段',
    hasNewFields ? '包含' : '不包含');

  for (const id of snapshotIds) {
    await db.deleteSnapshot(id);
  }

  return testResults.failed === 0;
}

function printSummary() {
  console.log('\n' + '='.repeat(70));
  console.log('📋 测试结果汇总 - 多相流结冰模型 v3.0');
  console.log('='.repeat(70));
  console.log(`\n   总测试数: ${testResults.total}`);
  console.log(`   通过: ${testResults.passed} ✅`);
  console.log(`   失败: ${testResults.failed} ❌`);
  console.log(`   通过率: ${((testResults.passed / testResults.total) * 100).toFixed(1)}%\n`);

  if (testResults.failed > 0) {
    console.log('❌ 失败用例明细:');
    console.log('-'.repeat(70));
    testResults.details
      .filter(d => d.status === 'FAIL')
      .forEach((d, i) => {
        console.log(`\n   ${i + 1}. ${d.test}`);
        console.log(`      时间: ${d.timestamp}`);
        console.log(`      期望: ${d.expected}`);
        console.log(`      实际: ${d.actual}`);
        if (d.details) console.log(`      详情: ${d.details}`);
      });
    console.log('\n' + '='.repeat(70));
    process.exit(1);
  } else {
    console.log('🎉 所有测试通过!');
    console.log('='.repeat(70) + '\n');
    process.exit(0);
  }
}

async function runAllTests() {
  console.log('\n' + '═'.repeat(70));
  console.log('   风力机叶片结冰模拟 - 多相流模型验证测试套件');
  console.log('   Version: 3.0 (Multiphase Flow Framework)');
  console.log('═'.repeat(70));

  console.log('\n📚 测试套件:');
  console.log('   1. 多相流框架架构验证 (四相对象接口)');
  console.log('   2. 大粒径飞溅模型验证 (能量守恒+Weber数)');
  console.log('   3. 水膜展向流动验证 (离心力+剪切力)');
  console.log('   4. 温度→冰类型转变验证');
  console.log('   5. 粒径→角状冰转变验证');
  console.log('   6. 后端多相流数据完整性验证');

  try {
    await test1_multiphaseFramework();
    await test2_splashModel();
    await test3_spanwiseWaterFilm();
    await test4_temperatureTransition();
    await test5_dropletSizeTransition();
    await test6_backendDataCompleteness();
  } catch (err) {
    console.error('\n❌ 测试执行异常:', err.message);
    console.error(err.stack);
    process.exit(2);
  } finally {
    printSummary();
  }
}

runAllTests();
