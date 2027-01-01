import { useCallback, useEffect, useState } from 'react';
import { getDesktopBridge } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError, Progress, Segmented, StatusBadge } from '../ui/primitives.js';

export type ProcessCategory = 'desktop' | 'backend' | 'media' | 'localAi';

export interface CategoryMetrics {
  readonly processCount: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly readBytesPerSec: number;
  readonly writeBytesPerSec: number;
}

export interface RuntimeProcessEntry {
  readonly pid: number;
  readonly parentPid: number | null;
  readonly name: string;
  readonly category: ProcessCategory;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly readBytesPerSec: number;
  readonly writeBytesPerSec: number;
  readonly uptimeSecs: number;
  readonly canStop: boolean;
}

export interface DiskPressureSnapshot {
  readonly availableBytes: number | null;
  readonly totalBytes: number | null;
  readonly level: 'none' | 'elevated' | 'severe';
}

export interface GpuMetricsSnapshot {
  readonly name: string;
  readonly utilizationPercent: number;
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
}

export interface RuntimeHistoryBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly ioBytesPerSec: number;
}

export interface RuntimeHistoryResponse {
  readonly windowSecs: number;
  readonly buckets: readonly RuntimeHistoryBucket[];
}

export interface RuntimeDiagnosticsSnapshot {
  readonly cpuPercent: number;
  readonly observedCpuSecs: number;
  readonly memoryBytes: number;
  readonly peakMemoryBytes: number;
  readonly processCount: number;
  readonly starts: number;
  readonly exits: number;
  readonly readBytesPerSec: number;
  readonly writeBytesPerSec: number;
  readonly observedReadBytes: number;
  readonly observedWriteBytes: number;
  readonly categories: {
    readonly desktop: CategoryMetrics;
    readonly backend: CategoryMetrics;
    readonly media: CategoryMetrics;
    readonly localAi: CategoryMetrics;
  };
  readonly processes: readonly RuntimeProcessEntry[];
  readonly disk: DiskPressureSnapshot;
  readonly gpu?: GpuMetricsSnapshot | null | undefined;
  readonly collectionMs: number;
  readonly sampledAtMs: number;
  readonly healthy: boolean;
}

export interface RuntimeMonitorApi {
  readonly snapshot: () => Promise<RuntimeDiagnosticsSnapshot>;
  readonly history?: (windowSecs: number) => Promise<RuntimeHistoryResponse>;
  readonly stopProcess: (pid: number) => Promise<void>;
}

const POLL_INTERVAL_MS = 1000;
type HistoryWindowSecs = '300' | '900' | '1800' | '3600';
type HistoryMetric = 'cpu' | 'memory';

function createDesktopRuntimeApi(): RuntimeMonitorApi | null {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  return {
    snapshot: () => bridge.invoke<RuntimeDiagnosticsSnapshot>('diagnostics_runtime_snapshot'),
    history: (windowSecs: number) =>
      bridge.invoke<RuntimeHistoryResponse>('diagnostics_runtime_history', { windowSecs }),
    stopProcess: (pid: number) => bridge.invoke<void>('diagnostics_stop_process', { pid }),
  };
}

function formatDurationCompact(secs: number): string {
  if (secs < 60) return `${Math.round(secs)}s`;
  if (secs < 3600) return `${(secs / 60).toFixed(1)}m`;
  return `${(secs / 3600).toFixed(1)}h`;
}

export function RuntimeResourceMonitor({
  api,
}: {
  readonly api?: RuntimeMonitorApi | null | undefined;
}) {
  const { t, formatBytes } = useI18n();
  const [resolvedApi] = useState<RuntimeMonitorApi | null>(() =>
    api !== undefined ? api : createDesktopRuntimeApi(),
  );
  const [snapshot, setSnapshot] = useState<RuntimeDiagnosticsSnapshot | null>(null);
  const [history, setHistory] = useState<RuntimeHistoryResponse | null>(null);
  const [historyWindow, setHistoryWindow] = useState<HistoryWindowSecs>('300');
  const [historyMetric, setHistoryMetric] = useState<HistoryMetric>('cpu');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingPid, setStoppingPid] = useState<number | null>(null);
  const [processesOpen, setProcessesOpen] = useState(false);

  const poll = useCallback(async () => {
    if (!resolvedApi) return;
    setRefreshing(true);
    try {
      const next = await resolvedApi.snapshot();
      setSnapshot(next);
      if (resolvedApi.history) {
        const nextHistory = await resolvedApi.history(Number(historyWindow));
        setHistory(nextHistory);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, [resolvedApi, historyWindow]);

  useEffect(() => {
    if (!resolvedApi) return;
    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [resolvedApi, poll]);

  async function handleStopProcess(pid: number) {
    if (!resolvedApi || stoppingPid !== null) return;
    setStoppingPid(pid);
    setError(null);
    try {
      await resolvedApi.stopProcess(pid);
      await poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStoppingPid(null);
    }
  }

  if (!resolvedApi) {
    return (
      <div className="kator-settings__group">
        <h4 className="kator-settings__group-title">{t('settings.diagnostics.monitorTitle')}</h4>
        <p className="kator-muted">{t('settings.diagnostics.monitorDesktopOnly')}</p>
      </div>
    );
  }

  const formatRate = (bytesPerSec: number) =>
    `${formatBytes(Math.max(0, Math.round(bytesPerSec)))}/s`;
  const categoryLabel = (category: ProcessCategory) => {
    switch (category) {
      case 'backend':
        return t('settings.diagnostics.catBackend');
      case 'media':
        return t('settings.diagnostics.catMedia');
      case 'localAi':
        return t('settings.diagnostics.catLocalAi');
      case 'desktop':
        return t('settings.diagnostics.catDesktop');
    }
  };

  const diskTone =
    snapshot?.disk.level === 'severe'
      ? 'danger'
      : snapshot?.disk.level === 'elevated'
        ? 'warning'
        : 'success';

  const diskLabel =
    snapshot?.disk.level === 'severe'
      ? t('settings.diagnostics.diskSevere')
      : snapshot?.disk.level === 'elevated'
        ? t('settings.diagnostics.diskElevated')
        : t('settings.diagnostics.diskNormal');

  const diskUsedPct =
    snapshot?.disk.availableBytes !== null &&
    snapshot?.disk.totalBytes !== null &&
    snapshot &&
    snapshot.disk.totalBytes > 0
      ? Math.round(
          ((snapshot.disk.totalBytes - snapshot.disk.availableBytes) / snapshot.disk.totalBytes) *
            100,
        )
      : undefined;

  return (
    <div className="kator-settings__group">
      <div className="kator-runtime__header">
        <div className="kator-runtime__title-row">
          <h4 className="kator-settings__group-title">{t('settings.diagnostics.monitorTitle')}</h4>
          <StatusBadge
            tone={snapshot?.healthy ? 'success' : 'neutral'}
            label={
              snapshot?.healthy
                ? t('settings.diagnostics.monitorHealthy')
                : t('settings.diagnostics.monitorLoading')
            }
          />
        </div>
        <div className="kator-runtime__header-actions">
          {snapshot ? (
            <span className="kator-muted kator-num">
              {t('settings.diagnostics.monitorCadence', {
                ms: snapshot.collectionMs.toFixed(1),
              })}
            </span>
          ) : null}
          <Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void poll()}>
            {t('settings.diagnostics.monitorRefresh')}
          </Button>
        </div>
      </div>

      {error !== null ? <InlineError>{error}</InlineError> : null}

      {snapshot ? (
        <>
          <div className="kator-runtime__card">
            <div className="kator-runtime__card-head">
              <span className="kator-runtime__card-title">
                {t('settings.diagnostics.footprintTitle')}
              </span>
              <span className="kator-muted">{t('settings.diagnostics.footprintDesc')}</span>
            </div>

            <div className="kator-runtime__kpis">
              <div className="kator-runtime__tile">
                <span className="kator-runtime__tile-label">
                  {t('settings.diagnostics.kpiCpu')}
                </span>
                <span className="kator-runtime__tile-value kator-num">
                  {snapshot.cpuPercent.toFixed(1)}%
                </span>
                <span className="kator-muted kator-num">
                  {t('settings.diagnostics.kpiCpuSub', {
                    time: formatDurationCompact(snapshot.observedCpuSecs),
                  })}
                </span>
              </div>

              <div className="kator-runtime__tile">
                <span className="kator-runtime__tile-label">
                  {t('settings.diagnostics.kpiMemory')}
                </span>
                <span className="kator-runtime__tile-value kator-num">
                  {formatBytes(snapshot.memoryBytes)}
                </span>
                <span className="kator-muted kator-num">
                  {t('settings.diagnostics.kpiMemorySub', {
                    peak: formatBytes(snapshot.peakMemoryBytes),
                  })}
                </span>
              </div>

              <div className="kator-runtime__tile">
                <span className="kator-runtime__tile-label">
                  {t('settings.diagnostics.kpiProcesses')}
                </span>
                <span className="kator-runtime__tile-value kator-num">{snapshot.processCount}</span>
                <span className="kator-muted kator-num">
                  {t('settings.diagnostics.kpiProcessesSub', {
                    starts: snapshot.starts,
                    exits: snapshot.exits,
                  })}
                </span>
              </div>

              <div className="kator-runtime__tile">
                <span className="kator-runtime__tile-label">
                  {t('settings.diagnostics.kpiDiskIo')}
                </span>
                <span className="kator-runtime__tile-value kator-num">
                  {formatRate(snapshot.readBytesPerSec + snapshot.writeBytesPerSec)}
                </span>
                <span className="kator-muted kator-num">
                  {t('settings.diagnostics.kpiDiskIoSub', {
                    read: formatRate(snapshot.readBytesPerSec),
                    write: formatRate(snapshot.writeBytesPerSec),
                  })}
                </span>
              </div>

              {snapshot.gpu ? (
                <div className="kator-runtime__tile kator-runtime__tile--wide">
                  <span className="kator-runtime__tile-label">
                    {t('settings.diagnostics.kpiGpu')} · {snapshot.gpu.name}
                  </span>
                  <span className="kator-runtime__tile-value kator-num">
                    {snapshot.gpu.utilizationPercent.toFixed(1)}%
                  </span>
                  <span className="kator-muted kator-num">
                    {t('settings.diagnostics.kpiGpuSub', {
                      used: formatBytes(snapshot.gpu.memoryUsedBytes),
                      total: formatBytes(snapshot.gpu.memoryTotalBytes),
                    })}
                  </span>
                </div>
              ) : null}
            </div>

            <div className="kator-runtime__categories">
              {(
                [
                  ['backend', snapshot.categories.backend],
                  ['media', snapshot.categories.media],
                  ['localAi', snapshot.categories.localAi],
                  ['desktop', snapshot.categories.desktop],
                ] as const
              ).map(([key, metrics]) => (
                <div key={key} className="kator-runtime__category">
                  <div className="kator-runtime__category-head">
                    <span className="kator-runtime__category-name">{categoryLabel(key)}</span>
                    <span className="kator-runtime__pill kator-num">{metrics.processCount}</span>
                  </div>
                  <div className="kator-runtime__category-grid kator-num">
                    <div>
                      <span className="kator-runtime__mini-label">CPU</span>
                      <span className="kator-runtime__mini-val">
                        {metrics.cpuPercent.toFixed(1)}%
                      </span>
                    </div>
                    <div>
                      <span className="kator-runtime__mini-label">
                        {t('settings.diagnostics.memShort')}
                      </span>
                      <span className="kator-runtime__mini-val">
                        {formatBytes(metrics.memoryBytes)}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {history && history.buckets.length > 0 ? (
              <div className="kator-runtime__history">
                <div className="kator-runtime__history-head">
                  <div className="kator-runtime__history-meta">
                    <span className="kator-runtime__card-title">
                      {t('settings.diagnostics.historyTitle')}
                    </span>
                    <span className="kator-muted kator-num">
                      {historyMetric === 'cpu'
                        ? `${Math.max(...history.buckets.map((b) => b.cpuPercent)).toFixed(1)}% peak`
                        : `${formatBytes(Math.max(...history.buckets.map((b) => b.memoryBytes)))} peak`}
                    </span>
                  </div>
                  <div className="kator-runtime__history-controls">
                    <Segmented<HistoryMetric>
                      ariaLabel={t('settings.diagnostics.historyMetricAria')}
                      value={historyMetric}
                      onChange={setHistoryMetric}
                      options={[
                        { value: 'cpu', label: 'CPU' },
                        { value: 'memory', label: t('settings.diagnostics.memShort') },
                      ]}
                    />
                    <Segmented<HistoryWindowSecs>
                      ariaLabel={t('settings.diagnostics.historyWindowAria')}
                      value={historyWindow}
                      onChange={setHistoryWindow}
                      options={[
                        { value: '300', label: '5m' },
                        { value: '900', label: '15m' },
                        { value: '1800', label: '30m' },
                        { value: '3600', label: '60m' },
                      ]}
                    />
                  </div>
                </div>
                <div className="kator-runtime__chart-wrap">
                  {(() => {
                    const values = history.buckets.map((bucket) =>
                      historyMetric === 'cpu' ? bucket.cpuPercent : bucket.memoryBytes,
                    );
                    const peakVal = Math.max(0, ...values);
                    const maxVal =
                      historyMetric === 'cpu'
                        ? peakVal <= 8
                          ? 10
                          : peakVal <= 20
                            ? 25
                            : peakVal <= 40
                              ? 50
                              : Math.max(100, Math.ceil(peakVal / 10) * 10)
                        : Math.max(256 * 1024 * 1024, peakVal * 1.15);
                    const width = 480;
                    const height = 88;
                    const count = Math.max(1, values.length - 1);
                    const points = values.map((val, idx) => {
                      const x = (idx / count) * width;
                      const y = height - Math.max(0, Math.min(1, val / maxVal)) * height;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    });
                    const linePoints = points.join(' ');
                    const areaPath = `M 0,${height} L ${points.join(' L ')} L ${width},${height} Z`;
                    const windowLabel =
                      historyWindow === '300'
                        ? '5m'
                        : historyWindow === '900'
                          ? '15m'
                          : historyWindow === '1800'
                            ? '30m'
                            : '60m';

                    return (
                      <>
                        <div className="kator-runtime__chart-axis kator-num">
                          <span>
                            {historyMetric === 'cpu'
                              ? '% Utilization'
                              : t('settings.diagnostics.memShort')}
                          </span>
                          <span>
                            {historyMetric === 'cpu'
                              ? `${Math.round(maxVal)}%`
                              : formatBytes(Math.round(maxVal))}
                          </span>
                        </div>
                        <svg
                          className="kator-runtime__chart"
                          viewBox={`0 0 ${width} ${height}`}
                          preserveAspectRatio="none"
                          role="img"
                          aria-label={t('settings.diagnostics.historyChartAria')}
                        >
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((step) => (
                            <line
                              key={`h-${step}`}
                              x1={0}
                              y1={(height * step) / 10}
                              x2={width}
                              y2={(height * step) / 10}
                              className="kator-runtime__grid-line"
                              vectorEffect="non-scaling-stroke"
                            />
                          ))}
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((step) => (
                            <line
                              key={`v-${step}`}
                              x1={(width * step) / 12}
                              y1={0}
                              x2={(width * step) / 12}
                              y2={height}
                              className="kator-runtime__grid-line"
                              vectorEffect="non-scaling-stroke"
                            />
                          ))}
                          <path d={areaPath} className="kator-runtime__area" />
                          <polyline
                            points={linePoints}
                            className="kator-runtime__line"
                            vectorEffect="non-scaling-stroke"
                          />
                        </svg>
                        <div className="kator-runtime__chart-axis kator-num">
                          <span>{windowLabel}</span>
                          <span>0</span>
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>
            ) : null}

            <div className="kator-runtime__health-grid">
              <div className="kator-runtime__health-card">
                <div className="kator-runtime__health-head">
                  <span className="kator-settings__row-label">
                    {t('settings.diagnostics.diskSpaceLabel')}
                  </span>
                  <StatusBadge tone={diskTone} label={diskLabel} />
                </div>
                <span className="kator-muted kator-num">
                  {snapshot.disk.availableBytes !== null && snapshot.disk.totalBytes !== null
                    ? t('settings.diagnostics.diskSpaceValue', {
                        free: formatBytes(snapshot.disk.availableBytes),
                        total: formatBytes(snapshot.disk.totalBytes),
                      })
                    : t('settings.diagnostics.unavailable')}
                </span>
                {diskUsedPct !== undefined ? (
                  <Progress
                    value={diskUsedPct}
                    ariaLabel={t('settings.diagnostics.diskSpaceLabel')}
                  />
                ) : null}
              </div>

              <div className="kator-runtime__health-card">
                <div className="kator-runtime__health-head">
                  <span className="kator-settings__row-label">
                    {t('settings.diagnostics.collectionHealthLabel')}
                  </span>
                  <StatusBadge
                    tone={snapshot.healthy ? 'success' : 'neutral'}
                    label={t('settings.diagnostics.monitorHealthy')}
                  />
                </div>
                <span className="kator-muted kator-num">
                  {t('settings.diagnostics.collectionTimeValue', {
                    ms: snapshot.collectionMs.toFixed(1),
                  })}
                </span>
              </div>
            </div>
          </div>

          <div className="kator-runtime__processes-section">
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={processesOpen}
              onClick={() => setProcessesOpen((open) => !open)}
            >
              {processesOpen
                ? t('settings.diagnostics.hideProcesses', { count: snapshot.processes.length })
                : t('settings.diagnostics.showProcesses', { count: snapshot.processes.length })}
            </Button>

            {processesOpen ? (
              <ul
                className="kator-runtime__process-list"
                aria-label={t('settings.diagnostics.processesAria')}
              >
                {snapshot.processes.map((proc) => (
                  <li key={proc.pid} className="kator-runtime__process-row">
                    <div className="kator-runtime__process-main">
                      <span className="kator-runtime__process-name">{proc.name}</span>
                      <span className="kator-muted kator-num">
                        {categoryLabel(proc.category)} · PID {proc.pid}
                      </span>
                    </div>
                    <div className="kator-runtime__process-metrics kator-num">
                      <span>{proc.cpuPercent.toFixed(1)}%</span>
                      <span>{formatBytes(proc.memoryBytes)}</span>
                      {proc.canStop ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-agent-confirm="true"
                          disabled={stoppingPid === proc.pid}
                          onClick={() => void handleStopProcess(proc.pid)}
                        >
                          {t('settings.diagnostics.stopProcess')}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
