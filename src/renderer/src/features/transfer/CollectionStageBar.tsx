import { Check } from 'lucide-react'
import type { CollectionSummary } from '../../../../core/library'
import { formatCount } from '../../../../shared/ru'
import type { JobSummary } from '../../../../shared/sync'
import type { CollectionStage } from '../../../../shared/types'

interface CollectionStageBarProps {
  stage: CollectionStage
  summary: CollectionSummary
  transferJob?: JobSummary
  onSelectStage: (stage: CollectionStage) => void
}

export function CollectionStageBar({
  stage,
  summary,
  transferJob,
  onSelectStage,
}: CollectionStageBarProps) {
  const unresolvedNonLocal = summary.destinations.unresolved + summary.destinations.deferred
  const localPending = summary.destinations['local-pending']
  const localAssigned = summary.destinations.local
  const spotifyAssigned = summary.destinations.spotify
  const readyTotal = spotifyAssigned + localAssigned
  const needsLocalStage = localPending > 0 || localAssigned > 0

  const reviewDone = unresolvedNonLocal === 0 && (readyTotal > 0 || localPending > 0)
  const localDone = reviewDone && localPending === 0
  const transferDone =
    transferJob?.state === 'complete' &&
    (transferJob.localCount === 0 || transferJob.reconcilePhase === 'verified')

  const canOpenLocal = needsLocalStage || stage === 'local'
  const canOpenVerify =
    (unresolvedNonLocal === 0 && localPending === 0 && readyTotal > 0) || stage === 'verify'
  const canOpenTransfer = Boolean(transferJob) || stage === 'transfer'

  const steps: {
    id: CollectionStage
    number: number
    label: string
    meta: string
    done: boolean
    disabled: boolean
    reason?: string
  }[] = [
    {
      id: 'review',
      number: 1,
      label: 'Разбор',
      meta: unresolvedNonLocal > 0 ? `осталось ${formatCount(unresolvedNonLocal)}` : 'готово',
      done: reviewDone,
      disabled: false,
    },
    {
      id: 'local',
      number: 2,
      label: 'Локальные файлы',
      meta: !needsLocalStage
        ? 'не требуются'
        : localPending > 0
          ? `нужно ${formatCount(localPending)}`
          : `готово ${formatCount(localAssigned)}`,
      done: localDone && needsLocalStage,
      disabled: !canOpenLocal,
      reason: !canOpenLocal ? 'В коллекции нет записей «Нужен локальный файл».' : undefined,
    },
    {
      id: 'verify',
      number: 3,
      label: 'Проверка коллекции',
      meta: readyTotal > 0 ? `${formatCount(readyTotal)} к переносу` : 'нет записей',
      done: Boolean(transferJob),
      disabled: !canOpenVerify,
      reason:
        unresolvedNonLocal > 0
          ? `Сначала заверши разбор (${formatCount(unresolvedNonLocal)} без решения).`
          : localPending > 0
            ? `Сначала подбери локальные файлы (${formatCount(localPending)}).`
            : readyTotal === 0
              ? 'Нет включённых записей для переноса.'
              : undefined,
    },
    {
      id: 'transfer',
      number: 4,
      label: 'Перенос в Spotify',
      meta: transferDone
        ? 'перенесено'
        : transferJob
          ? transferJob.state === 'running'
            ? 'идёт перенос'
            : transferJob.reconcilePhase === 'waiting-local'
              ? 'ждёт локальные'
              : 'в процессе'
          : 'финал',
      done: transferDone,
      disabled: !canOpenTransfer,
      reason: !canOpenTransfer
        ? 'Откроется после проверки готовой коллекции на шаге 3.'
        : undefined,
    },
  ]

  return (
    <nav className="collection-stage-bar" aria-label="Этапы переноса коллекции">
      <ol>
        {steps.map((item) => {
          const active = stage === item.id
          return (
            <li
              key={item.id}
              className={`${active ? 'active' : ''} ${item.done ? 'done' : ''} ${item.disabled ? 'disabled' : ''}`.trim()}
              aria-current={active ? 'step' : undefined}
            >
              <button
                type="button"
                disabled={item.disabled}
                title={item.reason}
                onClick={() => onSelectStage(item.id)}
              >
                <span className="stage-step-index" aria-hidden="true">
                  {item.done && !active ? <Check size={13} /> : item.number}
                </span>
                <span className="stage-step-text">
                  <strong>{item.label}</strong>
                  <small>{item.meta}</small>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
