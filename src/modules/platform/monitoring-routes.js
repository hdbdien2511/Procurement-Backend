// Giám sát hạ tầng (MON-01..MON-08): đọc Prometheus, Alertmanager, Loki trong mạng nội bộ.
// Truy vấn cố định, người dùng không truyền được PromQL.
const { Router } = require('express');
const { authenticate, requirePermission } = require('../identity/index');
const { config } = require('../../shared/config');
const { HttpError, h } = require('../../shared/http');

const monitoringRouter = Router();
monitoringRouter.use(authenticate, requirePermission('system.monitor'));

const DISK = '{fstype=~"ext4|xfs|btrfs"}';
const NET = '{device!~"lo|veth.*|br-.*|docker.*"}';
const CPU = '100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])))';
const RAM = '100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)';

async function getJson(base, path, params) {
  const url = new URL(path, base);
  Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${url.pathname}: HTTP ${res.status}`);
  return res.json();
}

const number = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

async function instant(query) {
  const body = await getJson(config.prometheusUrl, '/api/v1/query', { query });
  return body.data.result.map((x) => ({ labels: x.metric, value: number(x.value[1]) }));
}

const one = async (query) => (await instant(query))[0]?.value ?? null;

async function series(query, hours) {
  const end = Math.floor(Date.now() / 1000);
  const body = await getJson(config.prometheusUrl, '/api/v1/query_range', {
    query, start: end - hours * 3600, end, step: Math.max(15, Math.round((hours * 3600) / 120)),
  });
  return (body.data.result[0]?.values || []).map(([t, v]) => [t * 1000, number(v)]);
}

// Gộp nhiều truy vấn thành một bảng theo khóa.
async function table(keyOf, queries) {
  const rows = new Map();
  const names = Object.keys(queries);
  const results = await Promise.all(names.map((n) => instant(queries[n])));
  results.forEach((list, i) => {
    for (const { labels, value } of list) {
      const key = keyOf(labels);
      if (!key) continue;
      if (!rows.has(key)) rows.set(key, { name: key });
      rows.get(key)[names[i]] = value;
    }
  });
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function alerts() {
  const list = await getJson(config.alertmanagerUrl, '/api/v2/alerts', { active: true });
  return list.map((a) => ({
    name: a.labels.alertname,
    severity: a.labels.severity || 'warning',
    mon: a.labels.mon || '',
    summary: a.annotations?.summary || a.labels.alertname,
    since: a.startsAt,
  }));
}

async function errorLogs(hours) {
  const body = await getJson(config.lokiUrl, '/loki/api/v1/query_range', {
    query: '{service=~".+"} |~ "(?i)error|fatal|\\" 5[0-9][0-9] "',
    start: String((Date.now() - hours * 3600000) * 1e6), limit: 50, direction: 'backward',
  });
  return body.data.result
    .flatMap((s) => s.values.map(([ns, line]) => ({ at: Number(ns) / 1e6, service: s.stream.service, line: line.slice(0, 500) })))
    .sort((a, b) => b.at - a.at)
    .slice(0, 50);
}

async function snapshot(hours) {
  // Một nguồn phụ lỗi không làm hỏng cả trang, chỉ báo tên nguồn.
  const unavailable = [];
  const optional = (name, promise) => promise.catch((e) => {
    console.error(`monitoring ${name}: ${e.message}`);
    unavailable.push(name);
    return [];
  });
  const service = (l) => l.container_label_com_docker_compose_service;

  const [cpu, ram, disks, charts, containers, usage, endpoints, database, redis, backups, certs, firing, logs] = await Promise.all([
    one(CPU),
    one(RAM),
    table((l) => l.mountpoint, {
      used: `100 * (1 - node_filesystem_avail_bytes${DISK} / node_filesystem_size_bytes${DISK})`,
      size: `node_filesystem_size_bytes${DISK}`,
    }),
    Promise.all([
      series(CPU, hours),
      series(RAM, hours),
      series(`sum(rate(node_network_receive_bytes_total${NET}[5m]))`, hours),
      series(`sum(rate(node_network_transmit_bytes_total${NET}[5m]))`, hours),
    ]),
    table((l) => l.service, {
      running: 'procurement_container_running',
      unhealthy: 'procurement_container_unhealthy',
      restarts: 'procurement_container_restarts',
    }),
    table(service, {
      cpu: '100 * sum by (container_label_com_docker_compose_service) (rate(container_cpu_usage_seconds_total{name!=""}[5m]))',
      memory: 'sum by (container_label_com_docker_compose_service) (container_memory_working_set_bytes{name!=""})',
    }),
    table((l) => l.instance, { up: 'probe_success{job="http"}', seconds: 'probe_duration_seconds{job="http"}' }),
    Promise.all([
      one('pg_up'),
      one('sum(pg_stat_activity_count)'),
      one('max(pg_settings_max_connections)'),
      one('max(pg_stat_activity_max_tx_duration{datname!=""})'),
      one('sum(pg_database_size_bytes)'),
    ]),
    Promise.all([one('redis_up'), one('redis_memory_used_bytes')]),
    table((l) => l.target, {
      ok: 'procurement_backup_last_run_success',
      at: 'procurement_backup_last_success_timestamp_seconds',
    }),
    table((l) => l.instance, { expires: 'probe_ssl_earliest_cert_expiry{job="tls"}' }),
    optional('Alertmanager', alerts()),
    optional('Loki', errorLogs(hours)),
  ]);

  const byService = new Map(containers.map((c) => [c.name, c]));
  for (const u of usage) byService.set(u.name, { ...byService.get(u.name), ...u });

  return {
    at: Date.now(),
    host: { cpu, ram, disks },
    charts: { cpu: charts[0], ram: charts[1], netIn: charts[2], netOut: charts[3] },
    containers: [...byService.values()].sort((a, b) => a.name.localeCompare(b.name)),
    endpoints,
    postgres: { up: database[0], connections: database[1], maxConnections: database[2], longestTx: database[3], size: database[4] },
    redis: { up: redis[0], memory: redis[1] },
    backups,
    certs,
    alerts: firing,
    logs,
    unavailable,
  };
}

monitoringRouter.get(
  '/',
  h(async (req, res) => {
    if (!config.prometheusUrl) {
      throw new HttpError(503, 'MONITORING_OFF', 'Chưa bật bộ thu số liệu trên máy chủ (docker-compose.monitoring.yml).');
    }
    const hours = [1, 6, 24].includes(Number(req.query.hours)) ? Number(req.query.hours) : 6;
    try {
      res.json(await snapshot(hours));
    } catch (e) {
      console.error(`monitoring: ${e.message}`);
      throw new HttpError(503, 'MONITORING_UNAVAILABLE', 'Không đọc được số liệu từ Prometheus. Kiểm tra container prometheus.');
    }
  }),
);

module.exports = { monitoringRouter };
