/** 撤销/恢复历史：不可变快照栈 */

import type { Project } from './types';

export class ProjectHistory {
  private past: Project[] = [];
  private future: Project[] = [];
  private current: Project;

  constructor(initial: Project) {
    this.current = initial;
  }

  get value(): Project {
    return this.current;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** 提交一次编辑结果，清空恢复栈 */
  commit(next: Project): Project {
    if (next === this.current) return this.current;
    this.past.push(this.current);
    this.current = next;
    this.future = [];
    return this.current;
  }

  undo(): Project {
    const prev = this.past.pop();
    if (prev === undefined) return this.current;
    this.future.push(this.current);
    this.current = prev;
    return this.current;
  }

  redo(): Project {
    const next = this.future.pop();
    if (next === undefined) return this.current;
    this.past.push(this.current);
    this.current = next;
    return this.current;
  }
}
