const { ZodError } = require('zod');
const { AppError } = require('../utils/errors');

const notFoundHandler = (req, _res, next) => {
  next(new AppError(404, 'ROUTE_NOT_FOUND', `Route ${req.method} ${req.path} not found`));
};

/** Single place that converts any error into a consistent JSON response. */
function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong';
  let details;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body is not valid JSON';
  } else if (err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body too large';
  } else if (err.code === '23505') {
    status = 409; // unique violation
    code = 'DUPLICATE';
    message = 'A record with the same unique value already exists';
  } else if (err.code === '23503') {
    status = 409; // foreign key violation
    code = 'FOREIGN_KEY_VIOLATION';
    message = 'Referenced record does not exist or is still in use';
  } else if (err.code === '23514') {
    status = 409; // check constraint violation
    code = 'CONSTRAINT_VIOLATION';
    message = 'Value violates a database rule (e.g. negative stock)';
  }

  const log = req.log || console;
  if (status >= 500) log.error({ err }, 'unhandled error');
  else log.warn({ code, status }, message);

  if (res.headersSent) return;
  res.status(status).json({ error: code, message, details, requestId: req.id });
}

module.exports = { errorHandler, notFoundHandler };
