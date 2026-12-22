export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', code = 'BAD_REQUEST', cause?: unknown) {
    super(400, code, message, cause);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = 'Authentication is required', cause?: unknown) {
    super(401, 'UNAUTHENTICATED', message, cause);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access is forbidden', cause?: unknown) {
    super(403, 'FORBIDDEN', message, cause);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', cause?: unknown) {
    super(404, 'NOT_FOUND', message, cause);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', cause?: unknown) {
    super(409, 'CONFLICT', message, cause);
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(message = 'Request cannot be processed', cause?: unknown) {
    super(422, 'UNPROCESSABLE_ENTITY', message, cause);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests', cause?: unknown) {
    super(429, 'TOO_MANY_REQUESTS', message, cause);
  }
}

export class InternalServerError extends AppError {
  constructor(message = 'An unexpected error occurred', cause?: unknown) {
    super(500, 'INTERNAL_ERROR', message, cause);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service is unavailable', cause?: unknown) {
    super(503, 'SERVICE_UNAVAILABLE', message, cause);
  }
}
