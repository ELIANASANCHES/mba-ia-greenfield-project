export class MultipartUploadNotFoundError extends Error {
  constructor(key: string, options?: ErrorOptions) {
    super(`Multipart upload not found for "${key}"`, options);
    this.name = this.constructor.name;
  }
}

export class InvalidPartListError extends Error {
  constructor(key: string, options?: ErrorOptions) {
    super(`Storage rejected the part list for "${key}"`, options);
    this.name = this.constructor.name;
  }
}
