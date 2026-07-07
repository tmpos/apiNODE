import { EventEmitter } from 'node:events';

class RealtimeBus {
  constructor() {
    this.bus = new EventEmitter();
    this.bus.setMaxListeners(1000);
  }

  changedFields(oldRecord = {}, newRecord = {}) {
    const changes = {};
    for (const [key, value] of Object.entries(newRecord || {})) {
      if (JSON.stringify(oldRecord?.[key]) !== JSON.stringify(value)) changes[key] = value;
    }
    return changes;
  }

  emit(change) {
    const eventType = change.eventType || change.type || 'UPDATE';
    const commitTimestamp = new Date().toISOString();
    const payload = {
      event: 'postgres_changes',
      eventType,
      type: eventType,
      schema: change.schema || 'public',
      table: change.table,
      project_uid: change.project_uid,
      record_uid: change.new?.uid || change.old?.uid || null,
      commit_timestamp: commitTimestamp,
      errors: null,
      new: eventType === 'DELETE' ? null : (change.new || null),
      old: eventType === 'INSERT' ? null : (change.old || null),
      changes: eventType === 'UPDATE'
        ? this.changedFields(change.old, change.new)
        : eventType === 'INSERT'
          ? (change.new || {})
          : (change.old || {})
    };
    this.bus.emit('event', payload);
    this.bus.emit(`project:${payload.project_uid}`, payload);
    if (payload.table) this.bus.emit(`project:${payload.project_uid}:table:${payload.table}`, payload);
  }

  subscribe(req, res, projectUid, table = null, options = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const eventName = table ? `project:${projectUid}:table:${table}` : `project:${projectUid}`;
    const send = (payload) => {
      if (options.eventType && payload.eventType !== options.eventType) return;
      const body = options.changesOnly ? {
        event: payload.event,
        eventType: payload.eventType,
        type: payload.type,
        schema: payload.schema,
        table: payload.table,
        project_uid: payload.project_uid,
        record_uid: payload.record_uid,
        commit_timestamp: payload.commit_timestamp,
        errors: payload.errors,
        changes: payload.changes
      } : payload;
      res.write(`event: postgres_changes\n`);
      res.write(`data: ${JSON.stringify(body)}\n\n`);
    };
    this.bus.on(eventName, send);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      this.bus.off(eventName, send);
    });
  }
}

export const realtime = new RealtimeBus();
