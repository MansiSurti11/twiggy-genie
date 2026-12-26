export type DomainErrorCode =
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_DELIVERY_AREA"
  | "DIFFERENT_RESTAURANT"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CART_CHANGED"
  | "CART_EMPTY"
  | "HIGH_VALUE_ACK_REQUIRED"
  | "CANNOT_CANCEL"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED";

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }

  toJSON() {
    return {
      ok: false as const,
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function fail(
  code: DomainErrorCode,
  message: string,
  httpStatus?: number,
  details?: Record<string, unknown>
): DomainError {
  const defaultStatus: Record<DomainErrorCode, number> = {
    ALLERGEN_CONFLICT: 422,
    DIET_CONFLICT: 422,
    RESTAURANT_CLOSED: 422,
    OUT_OF_DELIVERY_AREA: 422,
    DIFFERENT_RESTAURANT: 409,
    CONFIRMATION_INVALID: 400,
    CONFIRMATION_EXPIRED: 410,
    CART_CHANGED: 409,
    CART_EMPTY: 400,
    HIGH_VALUE_ACK_REQUIRED: 400,
    CANNOT_CANCEL: 409,
    NOT_FOUND: 404,
    VALIDATION_ERROR: 400,
    UNAUTHORIZED: 401,
  };
  return new DomainError(code, message, httpStatus ?? defaultStatus[code], details);
}
