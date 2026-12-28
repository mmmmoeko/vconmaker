import { useProjectStore } from '../store/projectStore'
import { parseProjectFile } from './projectFile'
import { readProjectPackage } from './projectPackage'
import { useWorkspace } from '../store/persistence'
import { openImported } from '../store/workspace'
import { replacesSharedAudio } from '../share/session'

const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|flac|aiff?)$/i

export function isAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)
}

export function isPackageFile(file: File): boolean {
  return /\.zip$/i.test(file.name) || file.type === 'application/zip'
}

export function isProjectFile(file: File): boolean {
  return file.type === 'application/json' || /\.json$/i.test(file.name)
}

/**
 * 音源・プロジェクト一式（zip）・台本だけ（json）を中身から判別して開く。
 * どのボタンから来ても正しく処理されるので、押し間違えても困らない。
 * プロジェクトは必ず新しいものとして開き、いまの内容には触れない。
 */
export async function openAnyFile(file: File): Promise<void> {
  const store = useProjectStore.getState()

  if (isAudioFile(file)) {
    // 一覧に楽曲を落としたら、その曲で新しく作るところから始める
    if (!useWorkspace.getState().open) useWorkspace.setState({ draft: { audio: file } })
    else if (!replacesSharedAudio() || window.confirm(`「${file.name}」に替えると、共有している全員の楽曲が替わります。替えますか？`)) {
      await store.loadAudioFile(file)
    }
    return
  }

  try {
    if (isPackageFile(file)) {
      const { project, audio } = await readProjectPackage(file)
      await openImported(project, audio)
      if (!audio) store.toast('warn', 'プロジェクトは読み込みましたが、zip に音源が入っていませんでした')
    } else if (isProjectFile(file)) {
      const project = parseProjectFile(await file.text())
      await openImported(project, null)
      if (project.audio) {
        store.toast('info', `台本を読み込みました。続けて音源「${project.audio.fileName}」も読み込んでください。`)
      }
    } else {
      store.toast('error', `${file.name} は音源でもプロジェクトファイルでもありません`)
    }
  } catch (e) {
    store.toast('error', e instanceof Error ? e.message : 'プロジェクトファイルを読み込めませんでした')
  }
}

/** ファイル選択ダイアログを開く。hidden な <input> を JSX に置かずに済ませる */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => {
      const file = input.files?.[0] ?? null
      input.remove()
      resolve(file)
    })
    // キャンセルされたときにも DOM から消す
    input.addEventListener('cancel', () => {
      input.remove()
      resolve(null)
    })
    input.click()
  })
}

export const ACCEPT_AUDIO = 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac'
export const ACCEPT_ANY = `${ACCEPT_AUDIO},.zip,.json`

/** 音源を選ばせる */
export async function pickAudio() {
  const file = await pickFile(ACCEPT_AUDIO)
  if (file) await openAnyFile(file)
}

/** プロジェクトを選ばせる（間違えて音源を選んでも音源として読み込む） */
export async function pickProject() {
  const file = await pickFile(ACCEPT_ANY)
  if (file) await openAnyFile(file)
}
