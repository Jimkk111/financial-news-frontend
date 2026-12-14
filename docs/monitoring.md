# 应用监控

监控使用独立的 Compose 项目。在运行财经新闻前端的 Linux Docker 主机上，从仓库根目录执行下列命令。

| 数据 | 采集与存储 | Grafana 面板 |
| --- | --- | --- |
| Nginx 请求日志 | Alloy 读取 `logs/nginx/access.log`，写入 Loki | HTTP 和 API 请求量、QPS、5xx、P95、来源 IP 与国家、异常请求 |
| Linux 宿主机指标 | Prometheus 采集 Node Exporter | CPU、内存、磁盘、网络流量、1/5/15 分钟负载 |
| HTTPS 探测 | Prometheus 调用 Blackbox Exporter | 首页及新闻分类 API 的可用性和延迟、证书剩余天数 |

## 启动

先部署包含新版 `nginx.conf` 的前端。如果由 CI 部署，等该版本上线后再启动监控。手动更新已配置好 TLS 证书的前端时执行下列命令。

```bash
docker compose build frontend
docker compose run --rm --no-deps --entrypoint nginx frontend -t
docker compose up -d --no-deps frontend
```

复制监控环境变量模板，并为 `MONITORING_GRAFANA_ADMIN_PASSWORD` 设置独立密码。密码包含 `$` 或 `#` 等字符时，可用单引号包裹。

```bash
cp .env.monitoring.example .env.monitoring.local
chmod 600 .env.monitoring.local
docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'
```

将网桥 IPv4 地址填到 `.env.monitoring.local` 的 `MONITORING_NODE_EXPORTER_HOST`。Node Exporter 只在该地址的 `9100` 端口监听，同时采集宿主机的网络和文件系统指标。若部署域名与仓库默认值不同，将 `monitoring/prometheus/targets.yml` 中的两个 HTTPS 地址改为实际地址。API 探测目标应公开返回成功状态码和 `application/json`。

```bash
docker compose --env-file .env.monitoring.local -f compose.monitoring.yml config --quiet
docker compose --env-file .env.monitoring.local -f compose.monitoring.yml up -d
docker compose --env-file .env.monitoring.local -f compose.monitoring.yml ps
```

Grafana 在服务器的 `127.0.0.1:3101` 监听。本机通过 SSH 隧道访问，将示例 SSH 地址替换为你的服务器地址。如修改过 `MONITORING_GRAFANA_PORT`，同步修改转发目标端口。

```bash
ssh -N -L 3101:127.0.0.1:3101 user@your-server
```

打开 [本机 Grafana](http://127.0.0.1:3101/d/financial-news-overview)，使用 `admin` 和设置的密码登录。管理员密码环境变量用于 Grafana 首次初始化。已有数据卷的管理员密码可在 Grafana 中修改。

## 来源 IP 与地理分布

来源 IP 来自 Nginx 的 `$remote_addr`。站点经过 CDN 或负载均衡时，在 `nginx.conf` 的 `http` 块配置 `set_real_ip_from` 和 `real_ip_header`，将信任范围限定为实际代理的地址或 CIDR，并使用代理提供的客户端 IP 请求头。配置后用已知来源发起一次请求，核对日志中的 `client_ip`。 [Nginx Real IP 配置](https://nginx.org/en/docs/http/ngx_http_realip_module.html)

1. 从 MaxMind 获取 `GeoLite2-Country.mmdb` 并安装到 `logs/geoip/GeoLite2-Country.mmdb`。 [GeoLite2 下载说明](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/)
2. 在 `.env.monitoring.local` 中设置 `MONITORING_GEOIP_MODULE=geoip-country.alloy`。
3. 执行 `docker compose --env-file .env.monitoring.local -f compose.monitoring.yml up -d --force-recreate alloy`。再访问一次站点，新的公网请求会带上可查询的国家或地区字段。替换数据库后重复此命令，使采集器重新读取文件。

来源 IP 排行从日志解析 IP，不需要地理数据库。Grafana 用户可查询原始 IP，给需要排障的人员开通访问权限。Loki 日志保留 7 天，宿主机上的 Nginx 文件仍按现有 logrotate 配置轮转。旧文本日志继续留在原文件和归档中，监控看板从新版 JSON 日志开始统计。

## 验收与排查

1. 用浏览器访问首页和新闻分类，或执行下面的 `curl`。随后查看服务器上的 `logs/nginx/access.log`，确认有新 JSON 行并且记录了 `path`、`client_ip`、`request_time`。站点经过 CDN 缓存时，可改用实际会到达源站的 API 请求。

   ```bash
   curl -fsS -o /dev/null https://fsnews.mojodev.cn/
   curl -fsS -o /dev/null https://fsnews.mojodev.cn/api/news/categories
   ```

2. 等待 1–2 分钟，确认看板显示请求、两项 HTTPS 探测及宿主机指标。也可以在 Grafana Explore 中用 Loki 查询 `{job="nginx",probe="0"}`，用 Prometheus 查询 `up`、`probe_success`。
3. 如果看板没有数据，查看对应容器日志。Prometheus 的 `up{job="node"}` 为 `0` 时检查网桥地址和主机防火墙。API 探测失败时检查目标是否返回 JSON、是否跳转，以及 HTTPS 证书是否有效。

   ```bash
   docker compose --env-file .env.monitoring.local -f compose.monitoring.yml logs --tail=100 alloy loki prometheus node-exporter blackbox
   ```

Prometheus 已定义 HTTPS 探测失败、API 5xx 错误率升高、宿主机指标不可用、根分区空间不足的规则。可在 Grafana 的 Alert rules 查看规则状态。消息通知需要单独配置接收渠道和投递规则。当前探测器与应用在同一台服务器上，整机掉线的探测应放在另一台主机或外部监控服务。

请求量统计到达 Nginx 并写入 access log 的请求，包含 API 请求和爬虫访问。当前前端的静态资源和监控探测请求不计入总量。Vue 站内导航的 PV 可用前端分析工具采集。 [Umami 的 Vue SPA 接入说明](https://docs.umami.is/docs/guides/track-single-page-apps)
