# Docker Compose 部署指南

本项目已配置完整的 Docker 容器化部署方案。

---

## 前置要求

- Docker Engine >= 20.10
- Docker Compose >= 2.0
- 至少 512MB 可用内存

---

## 快速部署

```bash
# 1. 构建镜像并启动容器
docker-compose up -d

# 2. 查看服务状态
docker-compose ps

# 3. 查看日志
docker-compose logs -f wind-turbine-icing-sim

# 4. 停止服务
docker-compose down

# 5. 停止并清除数据
docker-compose down -v
```

---

## 服务配置

### 端口映射

| 容器端口 | 主机端口 | 说明 |
|---------|---------|------|
| 3000 | 3002 | Web应用 |

### 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| NODE_ENV | production | 运行环境 |
| PORT | 3000 | 服务端口 |

### 数据卷

| 卷名 | 容器内路径 | 说明 |
|------|-----------|------|
| icing-data | /app/data | SQLite数据库持久化 |

---

## 健康检查

容器内置健康检查，每30秒访问 `/api/weather` 验证服务状态。

```bash
# 手动检查健康状态
docker inspect --format='{{.State.Health.Status}}' wind-turbine-icing-simulator
```

状态值: `starting` → `healthy` / `unhealthy`

---

## 自定义部署

### 修改端口

编辑 `docker-compose.yml`:

```yaml
ports:
  - "8080:3000"  # 将主机端口改为8080
```

### 自定义环境变量

```yaml
environment:
  - NODE_ENV=production
  - PORT=3000
  - DB_PATH=/app/data/custom.db
```

### 扩展为多服务架构

```yaml
version: '3.8'

services:
  web:
    build: .
    ports:
      - "3002:3000"
    depends_on:
      - redis
    environment:
      - REDIS_URL=redis://redis:6379

  redis:
    image: redis:7-alpine
    volumes:
      - redis-data:/data

volumes:
  redis-data:
```

---

## 生产环境建议

1. **使用反向代理**: 配合 Nginx 提供 SSL 和负载均衡
2. **日志轮转**: 配置 Docker 日志驱动避免磁盘占用过大
3. **资源限制**:

```yaml
services:
  wind-turbine-icing-sim:
    deploy:
      resources:
        limits:
          cpus: '1.0'
          memory: 512M
        reservations:
          cpus: '0.5'
          memory: 256M
```

4. **定期备份数据卷**:

```bash
# 备份数据库
docker run --rm -v icing-data:/data -v $(pwd):/backup alpine tar czf /backup/icing-backup.tar.gz /data

# 恢复
docker run --rm -v icing-data:/data -v $(pwd):/backup alpine tar xzf /backup/icing-backup.tar.gz -C /
```

---

## 故障排查

| 问题 | 排查命令 |
|------|---------|
| 服务无法启动 | `docker-compose logs` |
| 端口冲突 | `netstat -tulpn | grep 3002` |
| 健康检查失败 | `docker exec wind-turbine-icing-simulator wget -qO- http://localhost:3000/api/weather` |
| 权限问题 | 确保数据卷目录可写 |
