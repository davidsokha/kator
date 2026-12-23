import type { ProjectManager } from '../project/project-manager.js';

const open = new Set<ProjectManager>();

/** Remembers a project so `closeTrackedProjects` can release its database before cleanup. */
export function trackProject<T extends ProjectManager>(manager: T): T {
  open.add(manager);
  return manager;
}

/** Windows refuses to delete an open file, so close every database before removing its folder. */
export function closeTrackedProjects(): void {
  for (const manager of open) manager.close();
  open.clear();
}
