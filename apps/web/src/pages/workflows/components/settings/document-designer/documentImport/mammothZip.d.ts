// mammoth ships its zip reader as plain JavaScript; only what the Word import uses.
declare module 'mammoth/lib/zipfile' {
  interface DocxZip {
    exists(name: string): boolean
    read(name: string, encoding?: string): Promise<string | Uint8Array>
  }
  export function openArrayBuffer(data: ArrayBuffer): Promise<DocxZip>
}
