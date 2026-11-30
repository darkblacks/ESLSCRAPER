// Quatro grupos globais; recursos comuns são reservados por toda a sequência.
export class GroupScheduler {
  constructor(limit = 4) { this.limit = limit; this.active = new Map(); this.queue = []; }
  run(keys, task, cancelled = () => false) {
    return new Promise((resolve, reject) => {
      this.queue.push({ keys: new Set(keys), task, cancelled, resolve, reject });
      this.pump();
    });
  }
  pump() {
    for (let i = 0; i < this.queue.length;) {
      const q = this.queue[i];
      if (q.cancelled()) { this.queue.splice(i, 1); q.resolve(); continue; }
      if (this.active.size >= this.limit) break;
      const conflict = a => [...q.keys].some(k => a.keys.has(k));
      if ([...this.active.values(), ...this.queue.slice(0,i)].some(conflict)) { i++; continue; }
      this.queue.splice(i, 1);
      const slot = [1,2,3,4].find(n => !this.active.has(n));
      this.active.set(slot,q);
      Promise.resolve().then(() => q.task(slot)).then(q.resolve,q.reject).finally(() => {
        this.active.delete(slot); this.pump();
      });
    }
  }
}
