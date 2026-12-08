import { z } from 'zod'
import {
  batchLinkLocalItemsSchema,
  collectionSchema,
  completenessSchema,
  rawTrackSchema,
  scanLocalFolderOptionsSchema,
  workingPatchSchema,
  type AppState,
} from '../../../shared/model'
import type { StateSync } from '../../../shared/sync'
import {
  exportCollectionDialog,
  inspectLocalPreflight,
  linkFileDialog,
  previewImportDialog,
  refreshLocalHashes,
} from '../../platform/files'
import { batchLinkLocalFiles, scanLocalFolderDialog } from '../../platform/local-scanner'
import { markTracksValidated } from '../../../core/collection'
import type { IpcHandler, IpcServices } from '../register'

const uuid = z.string().uuid()
const previewSchema = z.object({
  name: z.string().min(1).max(200),
  origin: z.string().max(200),
  tracks: z.array(rawTrackSchema).max(200_000),
  completeness: completenessSchema,
  restored: z.preprocess((v) => (v === null ? undefined : v), collectionSchema.optional()),
  range: z.preprocess(
    (v) => (v === null ? undefined : v),
    z
      .object({
        from: z.number().int().positive(),
        to: z.number().int().positive(),
      })
      .refine((r) => r.to >= r.from, 'Начальная позиция диапазона не может превышать конечную.')
      .optional(),
  ),
})

export function registerCollectionsIpc(handler: IpcHandler, services: IpcServices): void {
  const {
    main,
    store,
    spotifyConnection,
    jobs,
    spotifyBrowser,
    localPreview,
    vkSession,
    dataPath,
    changed,
  } = services

  handler('syncState', (cursor): StateSync => ({
    ...store.collectionSync(
      z
        .object({ session: z.string().uuid(), revision: z.number().int().nonnegative() })
        .nullable()
        .parse(cursor),
    ),
    overview: {
      jobs: store.jobSummaries(),
      settings: store.settings(),
      spotify: spotifyConnection.snapshot(),
      vk: vkSession.getStatus(),
      spotifyBrowser: spotifyBrowser.snapshot(),
      dataPath,
    },
  }))

  handler('state', (): AppState => ({
    collections: store.all(),
    jobs: store.jobs(),
    settings: store.settings(),
    spotify: spotifyConnection.snapshot(),
    vk: vkSession.getStatus(),
    spotifyBrowser: spotifyBrowser.snapshot(),
    dataPath,
  }))

  handler('previewImport', () => previewImportDialog(main))

  handler('importCollection', (preview) => {
    const parsed = previewSchema.parse(preview)
    markTracksValidated(parsed.tracks)
    const id = store.import(parsed)
    changed()
    return id
  })

  handler('renameCollection', (id, name) => {
    store.renameCollection(uuid.parse(id), z.string().min(1).max(200).parse(name))
    changed()
  })

  handler('deleteCollection', (id) => {
    const collectionId = uuid.parse(id)
    if (jobs.isBusyWithCollection(collectionId))
      throw new Error(
        'Перед удалением коллекции приостанови её задание и дождись завершения текущего запроса.',
      )
    store.deleteCollection(collectionId)
    changed()
  })

  handler('reorderCollections', (ids) => {
    store.reorderCollections(z.array(uuid).parse(ids))
    changed()
  })

  handler('repairCollection', (id, preview) => {
    const collectionId = uuid.parse(id)
    if (jobs.isBusyWithCollection(collectionId))
      throw new Error(
        'Перед синхронизацией приостанови задание этой коллекции и дождись завершения текущего запроса.',
      )
    const parsed = previewSchema.parse(preview)
    markTracksValidated(parsed.tracks)
    const result = store.repairCollection(collectionId, parsed)
    changed()
    return result
  })

  handler('patchRows', (id, ids, patch) => {
    store.patch(uuid.parse(id), z.array(uuid).parse(ids), workingPatchSchema.parse(patch))
    changed()
  })

  handler('undo', (id) => {
    const result = store.undo(uuid.parse(id))
    changed()
    return result
  })

  handler('confirmMetadataMatches', (id, ids) => {
    const result = store.confirmMetadataMatches(uuid.parse(id), z.array(uuid).min(1).parse(ids))
    changed()
    return result
  })

  handler('exportCollection', (id, format) => exportCollectionDialog(main, store, id, format))

  handler('linkFile', async (id, rowId) => {
    await linkFileDialog(main, store, id, rowId)
    changed()
  })

  handler('scanLocalFolder', (id, options) =>
    scanLocalFolderDialog(
      main,
      store,
      localPreview,
      uuid.parse(id),
      scanLocalFolderOptionsSchema.parse(options),
    ),
  )

  handler('batchLinkLocalFiles', async (id, items) => {
    const count = await batchLinkLocalFiles(
      store,
      uuid.parse(id),
      batchLinkLocalItemsSchema.parse(items),
    )
    changed()
    return count
  })

  handler('requestLocalPreview', (filePath) =>
    localPreview.issuePreview(z.string().min(1).max(4096).parse(filePath)),
  )

  handler('inspectLocalPreflight', (id) => inspectLocalPreflight(store, uuid.parse(id)))

  handler('refreshLocalHashes', async (id, rowIds) => {
    const count = await refreshLocalHashes(
      store,
      uuid.parse(id),
      z.array(uuid).min(1).parse(rowIds),
    )
    changed()
    return count
  })
}
