/**
 * MP4 のような大きなファイルは、いきなりダウンロードが始まるより
 * 先に保存先を決めてもらってから書き出すほうがフレンドリー。
 * File System Access API が使えるブラウザでは保存ダイアログを出す。
 */
export type SaveDestination = { write(blob: Blob): Promise<void> } | 'download' | null

declare global {
  interface Window {
    showSaveFilePicker?: (options?: {
      suggestedName?: string
      types?: { description?: string; accept: Record<string, string[]> }[]
    }) => Promise<FileSystemFileHandle>
  }
}

export async function chooseSaveDestination(
  suggestedName: string,
  description: string,
  mime: string,
  ext: string,
): Promise<SaveDestination> {
  // Safari / Firefox はダイアログ API が無いので従来どおりダウンロードに落とす
  if (!window.showSaveFilePicker) return 'download'
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: [{ description, accept: { [mime]: [ext] } }],
    })
    return {
      async write(blob: Blob) {
        const writable = await handle.createWritable()
        await writable.write(blob)
        await writable.close()
      },
    }
  } catch (e) {
    // 「キャンセル」は書き出し自体の中止。それ以外の失敗はダウンロードで続行
    if (e instanceof DOMException && e.name === 'AbortError') return null
    return 'download'
  }
}
