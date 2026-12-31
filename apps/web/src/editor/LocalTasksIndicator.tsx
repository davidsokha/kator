import { useEffect, useState } from 'react';
import type { LocalTaskErrorCode, LocalTaskStatus, LocalTasksResponse } from '@kator/contracts';
import { AudioWaveformIcon } from '../ui/icons.js';
import { Button, Popover, Progress, StatusBadge } from '../ui/primitives.js';

/** Server-backed local task feed surfaced in the shared header task popover. */
export interface LocalTasksApi {
  readonly list: () => Promise<LocalTasksResponse>;
  readonly cancel: (taskId: string) => Promise<LocalTaskStatus>;
}

function isActiveTask(task: LocalTaskStatus): boolean {
  return task.state === 'queued' || task.state === 'running' || task.state === 'cancelling';
}

function isVisibleTask(task: LocalTaskStatus): boolean {
  return isActiveTask(task) || task.state === 'failed';
}

function taskTitle(task: LocalTaskStatus): string {
  switch (task.kind) {
    case 'ocr':
      return 'Reading subtitles';
    case 'asr':
      return 'Transcribing speech';
    case 'tts':
      return 'Generating Khmer voice';
    case 'separation':
      return 'Separating dialogue and music';
  }
}

function errorDetail(code: LocalTaskErrorCode | null): string {
  switch (code) {
    case 'LOCAL_TASK_WORKER_UNAVAILABLE':
      return 'The local OCR worker is not available on this computer.';
    case 'LOCAL_TASK_QUEUE_FULL':
      return 'The background queue is full. Try again after another task finishes.';
    case 'LOCAL_TASK_TIMEOUT':
      return 'The worker took too long and was stopped.';
    case 'LOCAL_TASK_INVALID_OUTPUT':
      return 'The worker returned results Kator could not read.';
    case 'LOCAL_TASK_SOURCE_CHANGED':
      return 'The source file changed while it was being read.';
    case 'LOCAL_TASK_STORAGE_UNAVAILABLE':
      return 'The transcript could not be saved on this computer.';
    case 'LOCAL_TASK_EMPTY_OUTPUT':
      return 'The worker found no subtitle text.';
    case 'LOCAL_TASK_INVALID_REQUEST':
      return 'The task request was not valid.';
    case 'LOCAL_TASK_CANCELLED':
      return 'Stopped.';
    case 'LOCAL_TASK_WORKER_FAILED':
    case null:
      return 'The local worker could not finish.';
  }
}

function taskEtaSeconds(task: LocalTaskStatus, nowMs: number): number | null {
  if (task.state !== 'running' || task.progress === null) return null;
  if (task.progress >= 1) return 0;
  if (task.progress <= 0.01) return null;
  const startedMs = Date.parse(task.startedAt ?? task.createdAt);
  if (!Number.isFinite(startedMs)) return null;
  const elapsedMs = Math.max(0, nowMs - startedMs);
  if (elapsedMs <= 0) return null;
  return Math.max(0, Math.round((elapsedMs * (1 - task.progress)) / task.progress / 1000));
}

function etaLabel(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds <= 0) return 'Almost done';
  if (seconds < 60) return `About ${String(seconds)}s left`;
  return `About ${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s left`;
}

function taskDetail(task: LocalTaskStatus, nowMs: number): string {
  if (task.state === 'failed') return errorDetail(task.errorCode);
  if (task.state === 'cancelling') return 'Stopping.';
  if (task.state === 'queued') return 'Waiting for another background task to finish';
  if (task.progress === null) return 'Estimating time remaining…';
  // Speech, voice and separation tasks spend uneven time per step, so no estimate is shown.
  if (task.kind !== 'ocr') return 'Running locally on this computer';
  const eta = etaLabel(taskEtaSeconds(task, nowMs));
  return eta ? `Scanning frames · ${eta}` : 'Scanning frames for subtitle text';
}

/**
 * One shared header task popover: real states polled from the server, indeterminate progress when
 * the worker reports none, and cancellation for active tasks. It renders nothing when there is no
 * active or failed task to show.
 */
export function LocalTasksIndicator({
  api,
  onOpenDub,
  onTasksChange,
}: {
  readonly onOpenDub?: (() => void) | undefined;
  readonly api?: LocalTasksApi | undefined;
  readonly onTasksChange?: ((tasks: readonly LocalTaskStatus[]) => void) | undefined;
}) {
  const [tasks, setTasks] = useState<readonly LocalTaskStatus[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [listError, setListError] = useState(false);

  useEffect(() => {
    onTasksChange?.(tasks);
  }, [tasks, onTasksChange]);

  useEffect(() => {
    if (!api) {
      setListError(false);
      setTasks([]);
      setOpen(false);
      return;
    }
    const activeApi = api;
    let stopped = false;
    let timer: number | null = null;
    async function refresh() {
      try {
        const response = await activeApi.list();
        if (stopped) return;
        setTasks(response.tasks);
        setNowMs(Date.now());
        setListError(false);
      } catch {
        if (stopped) return;
        setListError(true);
      } finally {
        if (!stopped) timer = window.setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [api]);

  const visible = tasks.filter(isVisibleTask);
  const activeCount = visible.filter(isActiveTask).length;
  const hasTasks = visible.length > 0 || !!onOpenDub || listError;

  useEffect(() => {
    if (!hasTasks && open) setOpen(false);
  }, [hasTasks, open]);

  if (!hasTasks) return null;

  async function cancelTask(taskId: string): Promise<void> {
    if (!api || cancellingId) return;
    setCancellingId(taskId);
    setCancelError(null);
    try {
      const updated = await api.cancel(taskId);
      setTasks((previous) => previous.map((item) => (item.taskId === taskId ? updated : item)));
    } catch {
      setCancelError('Could not stop that task. Try again.');
    } finally {
      setCancellingId(null);
    }
  }

  const triggerLabel = listError ? (
    <span>Task status unavailable</span>
  ) : onOpenDub && activeCount === 0 ? (
    <>
      {' '}
      <AudioWaveformIcon size={16} /> Dubbing{' '}
    </>
  ) : activeCount > 0 ? (
    <>
      <AudioWaveformIcon size={16} />
      <span>
        Processing · {activeCount} {activeCount === 1 ? 'task' : 'tasks'}
      </span>
    </>
  ) : (
    <>
      <AudioWaveformIcon size={16} />
      <span>Task failed</span>
    </>
  );

  return (
    <Popover
      id="kator-local-tasks-popover"
      open={open}
      onOpenChange={setOpen}
      triggerLabel={triggerLabel}
      triggerAriaLabel={
        listError
          ? 'Background tasks, status unavailable'
          : onOpenDub && activeCount === 0
            ? 'Background tasks, dubbing'
            : activeCount > 0
              ? `Background tasks, ${activeCount} active`
              : 'Background tasks, 1 failed'
      }
      triggerTitle="Show background tasks"
      triggerClassName="kator-local-tasks__trigger"
      ariaLabel="Background tasks"
      width={340}
      side="bottom"
      align="center"
    >
      <div className="kator-local-tasks">
        <div className="kator-local-tasks__head">
          <strong>Background tasks</strong>
          <span className="kator-muted">Editing stays available</span>
        </div>
        {onOpenDub && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setOpen(false);
              onOpenDub();
            }}
          >
            Return to active dub
          </Button>
        )}
        {listError ? (
          <p className="kator-local-tasks__message" role="status">
            Task status is temporarily unavailable. Retrying automatically…
          </p>
        ) : null}
        {cancelError ? (
          <p className="kator-local-tasks__message" role="alert">
            {cancelError}
          </p>
        ) : null}
        <ul className="kator-local-tasks__list">
          {visible.map((task) => {
            const title = taskTitle(task);
            const active = isActiveTask(task);
            return (
              <li key={task.taskId} className="kator-local-task" data-state={task.state}>
                {active ? (
                  <Progress
                    ariaLabel={title}
                    label={title}
                    value={task.progress === null ? null : Math.round(task.progress * 100)}
                  />
                ) : (
                  <div className="kator-local-task__head">
                    <span>{title}</span>
                    <StatusBadge tone="danger" label="Failed" />
                  </div>
                )}
                <div className="kator-local-task__foot">
                  <span className="kator-muted">{taskDetail(task, nowMs)}</span>
                  {active ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={task.state === 'cancelling' || cancellingId === task.taskId}
                      aria-label={`Cancel ${title}`}
                      onClick={() => void cancelTask(task.taskId)}
                    >
                      {task.state === 'cancelling' ? 'Stopping…' : 'Cancel'}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Popover>
  );
}
