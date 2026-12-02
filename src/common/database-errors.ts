import { BadRequestException, ConflictException } from '@nestjs/common';

/** SQLSTATE 23505: unique_violation. */
export function isUniqueViolation(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}

export function rethrowUniqueViolation(error: unknown, message: string): never {
  if (isUniqueViolation(error)) throw new ConflictException(message);
  throw error;
}

/** SQLSTATE 23503: foreign_key_violation (cả lỗi do trigger tự phát với mã này). */
export function isForeignKeyViolation(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23503'
  );
}

/**
 * Lỗi ghi dữ liệu thường gặp → lỗi HTTP có thông điệp tiếng Việt:
 * trùng khóa duy nhất → 409, tham chiếu tới bản ghi không tồn tại → 400.
 */
export function rethrowWriteError(
  error: unknown,
  messages: { unique: string; foreignKey: string },
): never {
  if (isUniqueViolation(error)) throw new ConflictException(messages.unique);
  if (isForeignKeyViolation(error)) {
    throw new BadRequestException(messages.foreignKey);
  }
  throw error;
}
