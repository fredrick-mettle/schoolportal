import { describe, expect, it } from "vitest";
import {
  ACCEPTED_STUDENT_PHOTO_TYPES,
  MAX_STUDENT_PHOTO_BYTES,
  detectStudentPhotoMime,
  validateStudentPhoto,
} from "@/lib/student-photos";

function bytes(values: number[]) {
  return Uint8Array.from(values);
}

const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
const webp = [...new TextEncoder().encode("RIFF"), 0x08, 0x00, 0x00, 0x00, ...new TextEncoder().encode("WEBP"), 0x56];
const gif = [...new TextEncoder().encode("GIF89a"), 0x00];
const pdf = [...new TextEncoder().encode("%PDF-1.7"), 0x0a];

describe("student photo validation", () => {
  it("accepts only the three documented private formats", () => {
    expect(ACCEPTED_STUDENT_PHOTO_TYPES).toEqual(["image/jpeg", "image/png", "image/webp"]);
    expect(detectStudentPhotoMime(bytes(jpeg))).toBe("image/jpeg");
    expect(detectStudentPhotoMime(bytes(png))).toBe("image/png");
    expect(detectStudentPhotoMime(bytes(webp))).toBe("image/webp");
  });

  it("rejects other formats and empty files by content, not by extension", () => {
    expect(detectStudentPhotoMime(bytes(gif))).toBeNull();
    expect(detectStudentPhotoMime(bytes(pdf))).toBeNull();
    expect(detectStudentPhotoMime(bytes([]))).toBeNull();
    expect(() => validateStudentPhoto({ bytes: bytes(pdf), declaredType: "image/jpeg" })).toThrow(/JPEG, PNG, or WebP/);
    expect(() => validateStudentPhoto({ bytes: bytes([]) })).toThrow(/Choose a photo/);
  });

  it("rejects a file whose declared type disagrees with its bytes", () => {
    expect(() => validateStudentPhoto({ bytes: bytes(jpeg), declaredType: "image/png" }))
      .toThrow(/does not match its contents/);
  });

  it("enforces the 2 MB storage ceiling", () => {
    const oversized = new Uint8Array(MAX_STUDENT_PHOTO_BYTES + 1);
    oversized.set(bytes(jpeg), 0);
    expect(() => validateStudentPhoto({ bytes: oversized, declaredType: "image/jpeg" })).toThrow(/2 MB or smaller/);
  });

  it("returns the sniffed type and exact byte count for an accepted photo", () => {
    const photo = bytes(png);
    expect(validateStudentPhoto({ bytes: photo, declaredType: "image/png" })).toEqual({
      mimeType: "image/png",
      data: photo,
      sizeBytes: photo.byteLength,
    });
  });
});
