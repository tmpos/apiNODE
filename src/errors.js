export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function statusFromError(error) {
  if (error.status) return error.status;
  if (error.code && [401, 403, 404, 422, 429].includes(Number(error.code))) return Number(error.code);
  if (error.name === 'ValidationError') return 422;
  return 400;
}
