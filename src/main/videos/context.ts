// 나눠 둔 "내 영상" 작업(폴더 등록·품번 잇기·파일 정리)이 함께 쓰는 것. VideoService가 만들어 넘긴다.
import type { NameOverrides } from '@shared/types'
import type { CatalogFile } from './catalogReader'
import type { VideoMedia } from './media'
import type { VideoScanner } from './scanner'
import type { VideoStore } from './store'

export interface VideoCtx {
  store: VideoStore
  media: VideoMedia
  scanner: VideoScanner
  catalog: CatalogFile
  nameOverrides?: () => NameOverrides
  /** 목록이 바뀜 (화면에 새 목록을 보낸다) */
  changed(): void
}
