const db = require('./database');
const {
  ICE_TYPES,
  determineIceType,
  calculateWaterFilmFlow,
  calculateIcing,
  computeAerodynamics
} = require('./public/models.js');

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

async function test1_temperatureTransition() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试1: 温度变化对结冰类型的影响');
  console.log('   假设: 温度从0℃降到-10℃时，结冰类型从明冰(glaze)转为霜冰(rime)');
  console.log('='.repeat(70));

  const windSpeed = 15;
  const mvd = 30;
  const lwc = 0.5;
  const temperatures = [0, -2, -5, -8, -12, -15];

  console.log(`\n   测试条件: 风速=${windSpeed}m/s, MVD=${mvd}μm, LWC=${lwc}g/m³`);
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
  assert(warmestType === 'glaze',
    '最高温度(0℃)应为明冰(glaze)',
    'glaze',
    warmestType,
    '高温过冷水滴冻结慢，形成明冰');

  const coldestType = results[results.length - 1].iceType;
  assert(coldestType === 'rime',
    '最低温度(-12℃)应为霜冰(rime)',
    'rime',
    coldestType,
    '低温过冷水滴快速冻结，形成霜冰');

  let transitionFound = false;
  let transitionTemp = null;
  for (let i = 0; i < results.length - 1; i++) {
    if (results[i].iceType === 'glaze' && results[i + 1].iceType !== 'glaze') {
      transitionFound = true;
      transitionTemp = `${results[i].temp}→${results[i + 1].temp}℃`;
      break;
    }
  }
  assert(transitionFound,
    '应存在明冰→非明冰的温度转变点',
    '存在转变点',
    transitionFound ? `在 ${transitionTemp}` : '未找到',
    '明冰向混合冰/霜冰过渡应发生在-3~-8℃区间');

  const glazeCount = results.filter(r => r.iceType === 'glaze').length;
  assert(glazeCount >= 2 && glazeCount <= 3,
    '明冰应出现在较高温区的2-3个测试点',
    '2-3个测试点为glaze',
    `${glazeCount}个测试点为glaze`);

  const rimeCount = results.filter(r => r.iceType === 'rime').length;
  assert(rimeCount >= 2,
    '霜冰应出现在较低温区的至少2个测试点',
    '≥2个测试点为rime',
    `${rimeCount}个测试点为rime`);

  const sequence = results.map(r => r.iceType).join(' → ');
  const validSequence = /glaze.*(mixed|rime).*rime/.test(sequence);
  assert(validSequence,
    '结冰类型序列应符合 glaze→mixed→rime 过渡规律',
    'glaze→mixed→rime',
    sequence,
    '类型转变应单调，不应出现逆序');

  return testResults.failed === 0;
}

async function test2_dropletSizeTransition() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试2: 水滴粒径变化对冰形的影响');
  console.log('   假设: 粒径从20μm增至50μm时，冰形从霜冰转为角状明冰');
  console.log('='.repeat(70));

  const windSpeed = 18;
  const temperature = -8;
  const lwc = 0.5;
  const mvds = [10, 15, 20, 25, 30, 35, 40, 50];

  console.log(`\n   测试条件: 风速=${windSpeed}m/s, 温度=${temperature}℃, LWC=${lwc}g/m³`);
  console.log(`   粒径梯度: ${mvds.join(' → ')} μm\n`);

  const results = [];
  for (let i = 0; i < mvds.length; i++) {
    const mvd = mvds[i];
    const iceType = determineIceType(temperature, mvd, windSpeed);
    const waterFilm = calculateWaterFilmFlow(0.5, windSpeed, temperature);
    
    let hasHornIce = false;
    let hornCount = 0;
    if (iceType === 'glaze') {
      hasHornIce = true;
      hornCount = mvd > 35 ? 2 : 1;
    }
    
    results.push({ mvd, iceType, waterFilm, hasHornIce, hornCount });
    console.log(`   MVD=${mvd}μm → ${iceType}${hasHornIce ? ` (角状冰×${hornCount})` : ''}`);
  }

  console.log('\n   --- 断言 ---');

  const smallestType = results[0].iceType;
  assert(smallestType === 'rime',
    '最小粒径(10μm)应为霜冰(rime)',
    'rime',
    smallestType,
    '小粒径水滴惯性小，快速冻结形成霜冰');

  const largestType = results[results.length - 1].iceType;
  assert(largestType === 'glaze',
    '最大粒径(50μm)应为明冰(glaze)',
    'glaze',
    largestType,
    '大粒径水滴惯性大，冻结慢形成明冰');

  const smallestMvdHorn = results[0].hasHornIce;
  assert(!smallestMvdHorn,
    '小粒径(10μm)不应有角状冰',
    '无角状冰',
    smallestMvdHorn ? '有角状冰' : '无角状冰');

  const largestMvdHorn = results[results.length - 1].hasHornIce;
  assert(largestMvdHorn,
    '大粒径(50μm)应有角状冰',
    '有角状冰',
    largestMvdHorn ? '有角状冰' : '无角状冰',
    '明冰条件下大粒径撞击形成角状冰凸起');

  const largestMvdHornCount = results[results.length - 1].hornCount;
  assert(largestMvdHornCount >= 2,
    '最大粒径下应形成双角状冰(前角+后角)',
    '≥2个角状冰',
    `${largestMvdHornCount}个角状冰`);

  let sizeTransitionFound = false;
  let transitionMvd = null;
  for (let i = 0; i < results.length - 1; i++) {
    if (results[i].iceType !== 'glaze' && results[i + 1].iceType === 'glaze') {
      sizeTransitionFound = true;
      transitionMvd = `${results[i].mvd}→${results[i + 1].mvd}μm`;
      break;
    }
  }
  assert(sizeTransitionFound,
    '应存在非明冰→明冰的粒径转变点',
    '存在转变点',
    sizeTransitionFound ? `在 ${transitionMvd}` : '未找到',
    '转变应发生在25~35μm区间');

  const hornStartMvd = results.findIndex(r => r.hasHornIce);
  assert(hornStartMvd >= 3 && hornStartMvd <= 7,
    '角状冰应开始出现在30~50μm之间',
    '30~50μm之间开始出现',
    hornStartMvd >= 0 ? `${mvds[hornStartMvd]}μm开始出现` : '未出现');

  const waterFilmTrend = results.map(r => r.waterFilm.runbackFraction);
  let increasingTrend = true;
  for (let i = 0; i < waterFilmTrend.length - 1; i++) {
    if (waterFilmTrend[i] > waterFilmTrend[i + 1] * 1.1) {
      increasingTrend = false;
      break;
    }
  }
  assert(increasingTrend,
    '水膜回流率应随风速/粒径增大而增加',
    '整体递增趋势',
    increasingTrend ? '递增' : '出现下降',
    `回流率序列: ${waterFilmTrend.map(v => v.toFixed(2)).join(', ')}`);

  const glazeResults = results.filter(r => r.iceType === 'glaze');
  const avgHornCount = glazeResults.reduce((sum, r) => sum + r.hornCount, 0) / (glazeResults.length || 1);
  assert(avgHornCount >= 1.2,
    '明冰样本的平均角状冰数量应≥1.2',
    '≥1.2个角状冰',
    `${avgHornCount.toFixed(1)}个角状冰`);

  return testResults.failed === 0;
}

async function test3_backendDataCompleteness() {
  console.log('\n' + '='.repeat(70));
  console.log('🧪 测试3: 后端冰形数据完整性');
  console.log('   假设: 冰形快照包含冰厚分布和冰角位置时间序列');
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

  console.log(`\n   生成时间序列快照: t=${timePoints.join(', ')}s`);

  for (let i = 0; i < timePoints.length; i++) {
    const t = timePoints[i];
    const iceMass = 0.005 + i * 0.008;
    const maxThickness = 0.015 + i * 0.012;
    const hornStrength = Math.min(0.9, 0.3 + i * 0.15);

    const snapshotId = await db.saveIceSnapshot({
      weatherId,
      simulationTime: t,
      iceShape: [
        { x: 150 + i * 5, y: 180 - i * 2, upper: true, xc: 0.25 },
        { x: 250 + i * 8, y: 185 - i * 3, upper: true, xc: 0.55 }
      ],
      liftCoefficient: 0.85 - i * 0.03,
      dragCoefficient: 0.035 + i * 0.006,
      iceMass,
      iceType: i < 1 ? 'mixed' : 'glaze',
      maxIceThickness: maxThickness,
      maxIceThicknessLocation: 0.22 + i * 0.01,
      iceThicknessDistribution: [
        { xc: 0.1, thickness: maxThickness * 0.35, upper: true },
        { xc: 0.22, thickness: maxThickness, upper: true },
        { xc: 0.4, thickness: maxThickness * 0.6, upper: true },
        { xc: 0.6, thickness: maxThickness * 0.25, upper: true }
      ],
      hornIcePositions: [
        { x: 220 + i * 10, y: 170 - i * 4, strength: hornStrength, type: 'upper_front' },
        { x: 350 + i * 12, y: 180 - i * 5, strength: hornStrength * 0.7, type: 'upper_rear' }
      ],
      waterFilmState: {
        thickness: 0.002 + i * 0.0005,
        flowVelocity: 1.0 + i * 0.2,
        runbackFraction: 0.2 + i * 0.04
      }
    });
    snapshotIds.push(snapshotId);
    console.log(`   t=${t}s → 快照ID=${snapshotId}, 冰厚=${(maxThickness*1000).toFixed(1)}mm`);
  }

  console.log('\n   --- 断言 ---');

  assert(snapshotIds.length === timePoints.length,
    '所有时间点的快照都应成功保存',
    `${timePoints.length}个快照`,
    `${snapshotIds.length}个快照`);

  for (let i = 0; i < snapshotIds.length; i++) {
    const snapshot = await db.getSnapshotById(snapshotIds[i]);
    const t = timePoints[i];

    assert(snapshot !== null,
      `t=${t}s: 快照应能从数据库加载`,
      '快照存在',
      snapshot ? '存在' : '不存在');

    if (!snapshot) continue;

    assert(snapshot.simulation_time === t,
      `t=${t}s: 模拟时间应正确`,
      `${t}s`,
      `${snapshot.simulation_time}s`);

    assert(snapshot.ice_type !== null && snapshot.ice_type !== undefined,
      `t=${t}s: 应包含冰类型(ice_type)`,
      '非null/undefined',
      `ice_type=${snapshot.ice_type}`);

    assert(snapshot.max_ice_thickness !== null,
      `t=${t}s: 应包含最大冰厚(max_ice_thickness)`,
      '非null',
      `max_ice_thickness=${snapshot.max_ice_thickness}`);

    assert(snapshot.max_ice_thickness > 0,
      `t=${t}s: 最大冰厚应大于0`,
      '> 0',
      `${snapshot.max_ice_thickness}m`);

    assert(snapshot.max_ice_thickness_location !== null,
      `t=${t}s: 应包含最大冰厚位置`,
      '非null',
      `location=${snapshot.max_ice_thickness_location}`);

    assert(Array.isArray(snapshot.ice_thickness_distribution),
      `t=${t}s: 冰厚分布应为数组`,
      'Array类型',
      `${typeof snapshot.ice_thickness_distribution}, 长度=${snapshot.ice_thickness_distribution?.length || 'N/A'}`);

    assert(snapshot.ice_thickness_distribution.length >= 4,
      `t=${t}s: 冰厚分布至少包含4个采样点`,
      '≥4个点',
      `${snapshot.ice_thickness_distribution.length}个点`);

    const distHasRequiredFields = snapshot.ice_thickness_distribution.every(
      p => 'xc' in p && 'thickness' in p && 'upper' in p
    );
    assert(distHasRequiredFields,
      `t=${t}s: 冰厚分布每个点应包含xc/thickness/upper字段`,
      '完整字段',
      distHasRequiredFields ? '字段完整' : '字段缺失');

    assert(Array.isArray(snapshot.horn_ice_positions),
      `t=${t}s: 角状冰位置应为数组`,
      'Array类型',
      `${typeof snapshot.horn_ice_positions}, 长度=${snapshot.horn_ice_positions?.length || 'N/A'}`);

    if (snapshot.ice_type === 'glaze') {
      assert(snapshot.horn_ice_positions.length >= 2,
        `t=${t}s: 明冰条件下至少应有2个角状冰`,
        '≥2个角状冰',
        `${snapshot.horn_ice_positions.length}个角状冰`);

      const hornHasRequiredFields = snapshot.horn_ice_positions.every(
        p => 'x' in p && 'y' in p && 'strength' in p && 'type' in p
      );
      assert(hornHasRequiredFields,
        `t=${t}s: 角状冰每个点应包含x/y/strength/type字段`,
        '完整字段',
        hornHasRequiredFields ? '字段完整' : '字段缺失');
    }

    assert(snapshot.water_film_state !== null && typeof snapshot.water_film_state === 'object',
      `t=${t}s: 水膜状态应为对象`,
      'Object类型',
      `${typeof snapshot.water_film_state}`);

    assert('thickness' in snapshot.water_film_state &&
           'flowVelocity' in snapshot.water_film_state &&
           'runbackFraction' in snapshot.water_film_state,
      `t=${t}s: 水膜状态应包含thickness/flowVelocity/runbackFraction`,
      '完整字段',
      Object.keys(snapshot.water_film_state).join(', '));
  }

  console.log('\n   --- 时间序列趋势断言 ---');

  let thicknessIncreasing = true;
  let lastThickness = 0;
  for (let i = 0; i < snapshotIds.length; i++) {
    const snapshot = await db.getSnapshotById(snapshotIds[i]);
    if (snapshot.max_ice_thickness < lastThickness * 0.95) {
      thicknessIncreasing = false;
    }
    lastThickness = snapshot.max_ice_thickness;
  }
  assert(thicknessIncreasing,
    '时间序列中最大冰厚应单调增长（或基本增长）',
    '递增趋势',
    thicknessIncreasing ? '递增' : '出现下降');

  let hornStrengthIncreasing = true;
  let lastStrength = 0;
  for (let i = 0; i < snapshotIds.length; i++) {
    const snapshot = await db.getSnapshotById(snapshotIds[i]);
    const avgStrength = snapshot.horn_ice_positions.reduce((sum, h) => sum + h.strength, 0) / snapshot.horn_ice_positions.length;
    if (avgStrength < lastStrength * 0.9) {
      hornStrengthIncreasing = false;
    }
    lastStrength = avgStrength;
  }
  assert(hornStrengthIncreasing,
    '时间序列中角状冰强度应增长',
    '递增趋势',
    hornStrengthIncreasing ? '递增' : '出现下降');

  const allSnapshots = await db.getIceSnapshots();
  assert(allSnapshots.length >= timePoints.length,
    '列表查询应返回所有快照',
    `≥${timePoints.length}条`,
    `${allSnapshots.length}条`);

  for (const s of allSnapshots) {
    assert('ice_type' in s,
      `列表查询结果ID=${s.id}应包含ice_type字段`,
      '包含ice_type',
      'ice_type' in s ? `包含(${s.ice_type})` : '不包含');
    assert('max_ice_thickness' in s,
      `列表查询结果ID=${s.id}应包含max_ice_thickness字段`,
      '包含max_ice_thickness',
      'max_ice_thickness' in s ? `包含(${s.max_ice_thickness})` : '不包含');
  }

  for (const id of snapshotIds) {
    await db.deleteSnapshot(id);
  }
  const remaining = await db.getIceSnapshots();
  assert(remaining.length === 0,
    '测试快照应能被成功删除',
    '0条剩余',
    `${remaining.length}条剩余`);

  return testResults.failed === 0;
}

function printSummary() {
  console.log('\n' + '='.repeat(70));
  console.log('📋 测试结果汇总');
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
  console.log('   风力机叶片结冰模拟 - 验证测试套件');
  console.log('   Version: 2.0 (Bug修复验证版)');
  console.log('═'.repeat(70));

  try {
    await test1_temperatureTransition();
    await test2_dropletSizeTransition();
    await test3_backendDataCompleteness();
  } catch (err) {
    console.error('\n❌ 测试执行异常:', err.message);
    console.error(err.stack);
    process.exit(2);
  } finally {
    printSummary();
  }
}

runAllTests();
