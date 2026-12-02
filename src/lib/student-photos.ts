/**
 * Student photograph validation for private profile images.
 *
 * Photos are stored as private bytes in Postgres and served only to authorized
 * school staff, so the accepted formats are sniffed from the file contents
 * instead of trusting the browser-supplied MIME type.
 */

export const MAX_STUDENT_PHOTO_BYTES = 2 * 1024 * 1024;
export const ACCEPTED_STUDENT_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export type ValidatedStudentPhoto = {
  mimeType: string;
  data: Uint8Array;
  sizeBytes: number;
};

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number) {
  if (bytes.length < offset + length) return "";
  let value = "";
  for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index]);
  return value;
}

/** Returns the sniffed image type, or null when the bytes are not an accepted photo. */
export function detectStudentPhotoMime(bytes: Uint8Array) {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && asciiAt(bytes, 8, 4) === "WEBP") return "image/webp";
  return null;
}

export function validateStudentPhoto(input: { bytes: Uint8Array; declaredType?: string | null }): ValidatedStudentPhoto {
  const { bytes } = input;
  if (!bytes || bytes.byteLength === 0) throw new Error("Choose a photo file to upload.");
  if (bytes.byteLength > MAX_STUDENT_PHOTO_BYTES) {
    throw new Error("Student photos must be 2 MB or smaller. Use a cropped passport-size image.");
  }
  const mimeType = detectStudentPhotoMime(bytes);
  if (!mimeType) throw new Error("Student photos must be a JPEG, PNG, or WebP image.");
  if (input.declaredType && input.declaredType !== mimeType) {
    throw new Error("The photo file type does not match its contents. Re-export the image as JPEG and try again.");
  }
  return { mimeType, data: bytes, sizeBytes: bytes.byteLength };
}
