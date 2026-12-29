import {
  assertAcceptedFormat,
  isIsoMediaFormat,
  isMatroskaFormat,
  isoMediaContainer,
  parseEbmlDocType,
} from './media-format.util';
import { UnsupportedFormatError } from './video-processing.errors';

const EBML_ID = [0x1a, 0x45, 0xdf, 0xa3];
const EBML_VERSION = [0x42, 0x86, 0x81, 0x01];

const docTypeElement = (docType: string) => [
  ...[0x42, 0x82, 0x80 | docType.length],
  ...Buffer.from(docType, 'latin1'),
];

const ebmlHeader = (children: number[]) =>
  Uint8Array.from([
    ...EBML_ID,
    0x80 | children.length,
    ...children,
    // Start of the Segment element that follows the header
    ...[0x18, 0x53, 0x80, 0x67, 0x01, 0xff],
  ]);

describe('assertAcceptedFormat', () => {
  it.each([
    ['video/mp4', 'mp4', 'h264', 'aac'],
    ['video/mp4', 'mp4', 'h264', null],
    ['video/webm', 'webm', 'vp8', 'vorbis'],
    ['video/webm', 'webm', 'vp8', 'opus'],
    ['video/webm', 'webm', 'vp8', null],
    ['video/webm', 'webm', 'vp9', 'vorbis'],
    ['video/webm', 'webm', 'vp9', 'opus'],
    ['video/webm', 'webm', 'vp9', null],
  ] as const)(
    'should accept %s with %s, %s and %s',
    (contentType, container, videoCodec, audioCodec) => {
      expect(() =>
        assertAcceptedFormat(
          { container, videoCodec, audioCodec },
          contentType,
        ),
      ).not.toThrow();
    },
  );

  it.each([
    ['MOV', 'video/mp4', 'mov', 'h264', 'aac'],
    ['MKV with WebM codecs', 'video/webm', 'matroska', 'vp9', 'opus'],
    ['HEVC in MP4', 'video/mp4', 'mp4', 'hevc', 'aac'],
    ['MP3 audio in MP4', 'video/mp4', 'mp4', 'h264', 'mp3'],
    ['AV1 in WebM', 'video/webm', 'webm', 'av1', 'opus'],
    ['WebM sent as MP4', 'video/mp4', 'webm', 'vp9', 'opus'],
    ['MP4 sent as WebM', 'video/webm', 'mp4', 'h264', 'aac'],
  ] as const)(
    'should reject %s',
    (_name, contentType, container, videoCodec, audioCodec) => {
      expect(() =>
        assertAcceptedFormat(
          { container, videoCodec, audioCodec },
          contentType,
        ),
      ).toThrow(UnsupportedFormatError);
    },
  );
});

describe('ffprobe format names', () => {
  it('should recognize the shared MP4/MOV and WebM/MKV names', () => {
    expect(isIsoMediaFormat('mov,mp4,m4a,3gp,3g2,mj2')).toBe(true);
    expect(isIsoMediaFormat('matroska,webm')).toBe(false);
    expect(isMatroskaFormat('matroska,webm')).toBe(true);
    expect(isMatroskaFormat('avi')).toBe(false);
  });
});

describe('isoMediaContainer', () => {
  it.each([
    ['isom', 'mp4'],
    ['mp42', 'mp4'],
    ['qt  ', 'mov'],
    [undefined, 'mov'],
  ])('should turn major brand %p into %s', (majorBrand, container) => {
    expect(isoMediaContainer(majorBrand)).toBe(container);
  });
});

describe('parseEbmlDocType', () => {
  it.each(['webm', 'matroska'])('should read the DocType %s', (docType) => {
    const data = ebmlHeader([...EBML_VERSION, ...docTypeElement(docType)]);

    expect(parseEbmlDocType(data)).toBe(docType);
  });

  it('should ignore null padding after the DocType', () => {
    expect(parseEbmlDocType(ebmlHeader(docTypeElement('webm\0\0')))).toBe(
      'webm',
    );
  });

  it('should read sizes longer than one byte', () => {
    const child = docTypeElement('webm');
    const data = Uint8Array.from([
      ...EBML_ID,
      ...[0x01, 0, 0, 0, 0, 0, 0, child.length],
      ...child,
    ]);

    expect(parseEbmlDocType(data)).toBe('webm');
  });

  it('should use the default of the specification when it is missing', () => {
    expect(parseEbmlDocType(ebmlHeader(EBML_VERSION))).toBe('matroska');
  });

  it.each([
    ['no data', Uint8Array.of()],
    ['other content', Buffer.from('not a video')],
    ['a header cut in the middle', Uint8Array.from(EBML_ID.slice(0, 3))],
  ])('should return null for %s', (_name, data) => {
    expect(parseEbmlDocType(data)).toBeNull();
  });
});
