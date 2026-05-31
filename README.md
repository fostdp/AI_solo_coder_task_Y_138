# 风力机叶片结冰模拟系统 (Wind Turbine Blade Icing Simulator)

基于多相流物理模型的风力机叶片结冰全栈模拟应用，支持实时动画、气动性能分析和数据持久化。

---

## 项目特性

### 🔬 物理模型（多相流框架）

| 模块 | 说明 |
|------|------|
| **气相流场** (FlowField) | 计算局部速度、马赫数、雷诺数、剪切应力 |
| **水滴相** (DropletPhase) | Stokes数收集效率、Weber数飞溅判据（stick/deposit/rebound/breakup四态） |
| **水膜相** (WaterFilmPhase) | 20分段有限体积法，弦向+展向双方向流动，显式迎风格式输运 |
| **冰相** (IcePhase) | 分段上下表面冰厚、法向生长、角状冰形成判据 |

### 🎨 前端可视化

- **Canvas动画**：NACA 2412翼型截面、过冷水滴粒子流、冰形实时生长
- **气动性能曲线**：升力系数(Cl)、阻力系数(Cd)实时时间序列图
- **冰质量累积曲线**：冰生长过程可视化
- **飞溅指示器**：大粒径水滴飞溅状态实时监测
- **水膜流动箭头**：弦向/展向流速矢量显示

### 💾 后端数据存储

- SQLite数据库存储气象参数和冰形快照
- 快照包含：冰类型、冰厚分布、角状冰位置、水膜状态、多相流完整状态
- REST API支持增删改查

### 🐳 Docker Compose部署

- 一键部署，容器化运行
- 健康检查自动监控
- 数据卷持久化

---

## 快速开始

### 本地开发

```bash
# 安装依赖
npm install

# 启动服务
npm start
# 访问 http://localhost:3002
```

### Docker Compose部署

```bash
# 构建并启动
docker-compose up -d

# 查看日志
docker-compose logs -f

# 停止服务
docker-compose down

# 停止并清除数据卷
docker-compose down -v
```

服务启动后访问: http://localhost:3002

---

## API接口

### 气象参数

```bash
# 保存气象参数
POST /api/weather
{
  "windSpeed": 15,
  "temperature": -5,
  "lwc": 0.5,
  "mvd": 30,
  "angleOfAttack": 5,
  "simTime": 120
}

# 获取气象历史
GET /api/weather
```

### 冰形快照

```bash
# 保存快照（包含完整多相流状态）
POST /api/snapshot
{
  "simTime": 120,
  "iceMass": 0.156,
  "iceShape": [...],
  "iceType": "glaze",
  "iceThicknessDistribution": [...],
  "hornIcePositions": [...],
  "maxIceThickness": 0.045,
  "waterFilmState": {...},
  "multiphaseState": {...},
  "liftCoefficient": 1.23,
  "dragCoefficient": 0.045
}

# 获取快照列表
GET /api/snapshot

# 获取单个快照
GET /api/snapshot/:id

# 删除快照
DELETE /api/snapshot/:id
```

---

## 风力机防冰策略

### 🌡️ 结冰环境条件

根据本模拟器的物理模型，结冰发生在以下条件范围内：

| 参数 | 结冰范围 | 严重结冰条件 |
|------|---------|-------------|
| 温度 | -20°C ~ 0°C | -10°C ~ -2°C |
| 液态水含量(LWC) | 0.1 ~ 1.0 g/m³ | > 0.5 g/m³ |
| 中值体积直径(MVD) | 10 ~ 50 μm | > 30 μm |
| 风速 | 5 ~ 30 m/s | > 15 m/s |

### ❄️ 冰类型识别

根据模拟结果，冰类型可分为三类：

| 冰类型 | 形成条件 | 危害等级 | 特征 |
|--------|---------|---------|------|
| **霜冰 (Rime Ice)** | T < -10°C, MVD < 20μm | ⭐⭐⭐ | 白色不透明、质地疏松、气动影响较小 |
| **混合冰 (Mixed Ice)** | -10°C < T < -5°C | ⭐⭐⭐⭐ | 部分透明、硬度中等 |
| **明冰 (Glaze Ice)** | T > -5°C, MVD > 30μm | ⭐⭐⭐⭐⭐ | 透明坚硬、形成角状冰、严重破坏气动外形 |

### 🛡️ 防冰系统设计

#### 1. 主动防冰系统（Preventive Anti-Icing）

| 系统类型 | 原理 | 适用场景 | 能耗 |
|---------|------|---------|------|
| **电热防冰** | 在叶片前缘铺设加热元件，保持表面温度 > 0°C | 明冰条件、大粒径 | 高 |
| **热气动防冰** | 从压缩机引气加热叶片表面 | 燃气轮机混合驱动 | 中 |
| **超声波防冰** | 高频振动阻止冰层附着 | 霜冰条件、低风速 | 低 |
| **涂层防冰** | 超疏水/疏冰涂层降低表面能 | 全场景（作为辅助） | 无 |

#### 2. 除冰系统（De-icing）

| 系统类型 | 原理 | 适用场景 |
|---------|------|---------|
| **机械除冰** | 气动膨胀管、电脉冲振动破碎冰层 | 霜冰、薄冰层 |
| **化学除冰** | 喷洒乙二醇等冰点降低剂 | 紧急情况（环保限制） |
| **微波除冰** | 选择性加热冰层与表面界面 | 厚冰层、明冰 |

#### 3. 运行策略

```
风速 > 15m/s 且温度 -5°C ~ 0°C:
  → 启动电热防冰（前缘区域）
  → 降低功率输出10-20%
  → 加强监测频率

温度 < -10°C 且 MVD < 20μm:
  → 运行机械除冰（间歇式）
  → 保持额定功率
  → 监测结冰速率

结冰速率 > 0.5 g/s:
  → 启动紧急除冰程序
  → 降低功率至50%
  → 考虑停机除冰
```

### 📊 防冰效果评估

使用本模拟器评估防冰策略效果：

```javascript
// 示例：评估电热防冰效果
const strategy = {
  name: '电热防冰',
  heatingPower: 500,  // W/m²
  heatedArea: 0.3,    // 弦长分数
  surfaceTemp: 2      // °C
};

// 运行模拟对比
// 1. 无防冰系统的基准结冰
// 2. 施加防冰策略后的结冰
// 3. 比较升阻比变化、冰质量累积速率
```

### ⚠️ 设计建议

1. **前缘区域优先保护**：模拟显示90%以上的冰积聚在弦长0~30%的前缘区域
2. **明冰条件需加强防护**：角状冰导致气动性能下降50%以上
3. **高风速条件需考虑水膜流动**：风速>15m/s时水膜回流明显，需均匀加热
4. **监测系统联动**：建议结合冰探测器、振动传感器实现闭环控制

---

## 项目结构

```
AI_solo_coder_task_Y_138/
├── server.js                 # Express服务器
├── database.js               # SQLite数据库封装
├── multiphase_models.js      # 多相流结冰模型
├── Dockerfile                # Docker镜像定义
├── docker-compose.yml        # Docker Compose配置
├── package.json              # 项目依赖
├── validation_test_v3.js     # 物理模型验证测试
├── public/
│   ├── index.html            # 前端页面
│   ├── style.css             # 样式
│   └── app.js                # 前端模拟逻辑
└── icing_simulation.db       # SQLite数据库（运行时生成）
```

---

## 验证测试

```bash
# 运行物理模型验证测试（102个断言）
node validation_test_v3.js
```

测试覆盖：
- 多相流框架接口验证
- 大粒径飞溅模型验证
- 水膜展向流动验证
- 温度→冰类型转变验证
- 粒径→角状冰转变验证
- 后端数据完整性验证

---

## 技术栈

| 层级 | 技术 |
|------|------|
| 前端 | HTML5 Canvas, Vanilla JavaScript |
| 后端 | Node.js, Express.js |
| 数据库 | SQLite (better-sqlite3) |
| 部署 | Docker, Docker Compose |

---

## License

MIT
