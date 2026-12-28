export interface CompletedUploadPart {
  partNumber: number;
  etag: string;
}

export interface StoredPart extends CompletedUploadPart {
  size: number;
}

export interface StoredObject {
  size: number;
  contentType: string | undefined;
}
