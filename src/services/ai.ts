import * as aiApi from '@/api/ai'
import { ApiError } from '@/api/request'
import type { ChatMessage, SessionInfo, GenerationRecord, GenerationSnapshot, GenerationHandle, GenerationStatus } from '@/types'
import { extractSseFrames } from '@/utils/sse'
import { readWithIdleTimeout } from '@/utils/stream'
import { normalizeSessions, normalizeChatMessages, normalizeSources } from '@/utils/aiNormalize'

export { deleteSession, updateSessionTitle, chatCompletion, healthCheck } from '@/api/ai'

export async function createSession(): Promise<{ sessionId: string }> {
  const data = await aiApi.createSession()
  return { sessionId: data.sessionId || data.session_id || '' }
}

export async function getSessions(): Promise<SessionInfo[]> {
  return normalizeSessions(await aiApi.getSessions())
}

export async function getSessionMessages(sessionId: string): Promise<ChatMessage[]> {
  return normalizeChatMessages(await aiApi.getSessionMessages(sessionId))
}

export function isGenerationTerminal(status: GenerationStatus): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'failed'
}

const cacheKey = (owner: string) => 'aiGenerationTasks:' + owner
const isOnline = () => navigator.onLine !== false

export function readGenerationRecords(owner: string): GenerationRecord[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(cacheKey(owner)) || '[]')
    if (!Array.isArray(value)) return []
    return value.filter((item): item is GenerationRecord => !!item && typeof item.key === 'string' &&
      !!item.request && Array.isArray(item.request.messages) && typeof item.assistantMessageId === 'string')
  } catch {
    return []
  }
}

export function saveGenerationRecord(owner: string, record: GenerationRecord) {
  const records = readGenerationRecords(owner).filter(item => item.key !== record.key)
  // 创建之前必须保存原始请求及幂等键；保存失败时不发送网络请求。
  localStorage.setItem(cacheKey(owner), JSON.stringify([...records, record]))
}

function forgetGeneration(owner: string, key: string) {
  localStorage.setItem(cacheKey(owner), JSON.stringify(readGenerationRecords(owner).filter(item => item.key !== key)))
}

function httpStatus(error: unknown): number {
  if (error instanceof ApiError) return Number(error.code) || 0
  return Number((error as { response?: { status?: number } })?.response?.status) || 0
}

export function generationErrorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message
    : (error as { response?: { data?: { msg?: string } } })?.response?.data?.msg || '连接中断，正在恢复对话'
}

/** 持久任务订阅器。abort 只断开订阅，cancel 才请求停止远端任务。 */
export function followGeneration(
  owner: string,
  record: GenerationRecord,
  callbacks: { onUpdate: (record: GenerationRecord) => void; onError: (error: unknown) => void },
): GenerationHandle {
  // 阅读主线：准备任务 → 获取快照 → 订阅读取 → 解码分帧 → 累计内容 → 通知 Store。
  // owner 用于隔离账号缓存；record 保存本次操作及任务进度；callbacks 把变化交给 Store。
  // 1. 本机订阅状态与辅助函数
  // detached 表示本机不再跟踪该任务，不代表后台生成已经停止。
  let detached = false
  // 每轮请求使用新的控制器：上一轮 abort 后的 signal 无法再次使用。
  let controller: AbortController | undefined
  // 当前等待的唤醒入口，联网、停止或退出跟踪时都可以提前结束等待。
  let wake: (() => void) | undefined
  // 连续连接失败次数，用于计算退避时间；收到有效事件后归零。
  let retry = 0
  const publish = () => {
    // 先保存，再通知展示层，保证页面刷新后能恢复相同的内容和游标。
    // 此处每个事件都会通知；50ms 合并气泡更新在 Store 的 attachRecord/onUpdate 中完成。
    saveGenerationRecord(owner, record)
    callbacks.onUpdate(record)
  }
  const wait = (delay?: number) => new Promise<void>(resolve => {
    // 有 delay 时等待退避时间；无 delay 时一直等到外部调用 wake（例如恢复联网）。
    let timer: ReturnType<typeof setTimeout> | undefined
    wake = () => {
      if (timer !== undefined) clearTimeout(timer)
      wake = undefined
      resolve()
    }
    if (delay !== undefined) timer = setTimeout(() => wake?.(), delay)
  })
  const online = () => wake?.()
  // 断网只中断当前 HTTP/SSE 连接，让外层循环进入离线等待，不调用取消接口。
  const offline = () => controller?.abort()
  const adopt = (snapshot: GenerationSnapshot) => {
    // 快照必须属于正在跟踪的任务，不能把另一个任务的内容混入当前回复。
    if (record.snapshot && snapshot.generationId !== record.snapshot.generationId) {
      throw new ApiError('400', '任务信息不一致，请重新加载会话')
    }
    // 使用完整快照替换本地数据，而不是追加，避免重连后正文、来源重复。
    record.snapshot = { ...snapshot, sources: normalizeSources(snapshot.sources) || [] }
    publish()
  }
  const finish = () => {
    // 最终快照已确认：通知 UI 收尾，再移除待恢复缓存；历史回复仍由后端保存。
    record.cancelPending = false
    record.connection = 'complete'
    record.error = undefined
    publish()
    forgetGeneration(owner, record.key)
    return record.snapshot
  }

  window.addEventListener('online', online)
  window.addEventListener('offline', offline)
  // 立即启动异步跟踪，调用者先拿到 handle，通过 promise 等待完成或跟踪结束。
  const promise = (async () => {
    try {
      while (!detached) {
        // 外层循环管理连接生命周期；内层读取循环只消费本次连接的事件。
        if (!isOnline()) {
          // 离线期间保存待取消意图并更新提示，避免持续发送必然失败的请求。
          record.connection = record.cancelPending ? 'stop_pending' : 'offline'
          publish()
          await wait()
          continue
        }
        controller = new AbortController()
        try {
          // 2. 创建任务（或重试回复）：只有尚未拿到任务 ID 时才进入此分支。
          // 创建超时后仍用 record 中的原请求/原任务 ID 和同一幂等键重发。
          if (!record.snapshot) {
            record.connection = record.cancelPending ? 'stop_pending' : 'creating'
            publish()
            const created = record.retryOf
              // 重试接口不传上下文；原任务 ID 固定，后端复用其上下文。
              ? await aiApi.retryGeneration(record.retryOf, record.key, controller.signal)
              : await aiApi.createGeneration(record.request, record.key, controller.signal)
            // 即使用户刚切换会话，也先保存已接受的任务 ID，避免下次误创建。
            record.snapshot = { ...created, lastSeq: record.retryOf ? 0 : created.lastSeq, content: '', reasoning: '', sources: [], errorCode: null }
            // 重试成功后先清空回复，从零补发新任务的事件；幂等响应可能已是运行中或终态。
            record.startFromZero = !!record.retryOf
            saveGenerationRecord(owner, record)
            if (detached) return undefined
            callbacks.onUpdate(record)
          }
          // 3. 同步主动停止：先发 cancel，再继续跟踪 cancel_requested，直到真正结束。
          if (record.cancelPending) {
            record.connection = 'stopping'
            publish()
            adopt(await aiApi.cancelGeneration(record.snapshot.generationId, controller.signal))
            if (detached) return undefined
            if (isGenerationTerminal(record.snapshot.status)) return finish()
            // 请求已被服务器接受，无需重复发送；后续靠任务状态确认取消完成。
            record.cancelPending = false
            publish()
          }
          record.connection = record.snapshot.status === 'cancel_requested' ? 'stopping' : 'connecting'
          publish()
          // 4. 准备订阅：通常先拉快照；重试刚成功时从空内容、游标 0 开始重放。
          // 重连总是先用事务快照替换内容和游标，再订阅未读事件。
          const snapshot = record.startFromZero ? record.snapshot :
            await aiApi.getGeneration(record.snapshot.generationId, controller.signal)
          if (detached) return undefined
          adopt(snapshot)
          if (!record.startFromZero && isGenerationTerminal(snapshot.status)) return finish()
          // afterSeq 表示本地已经应用的最后一个事件序号，服务端补发后续事件。
          const response = await aiApi.subscribeGeneration(snapshot.generationId, snapshot.lastSeq, controller.signal)
          if (detached) { controller.abort(); return undefined }
          // Fetch 返回的 body 是 ReadableStream，读取器每次提供一块 Uint8Array 字节。
          // 网络分片可能包含多条 SSE 事件，也可能只包含一条事件的一部分。
          const reader = response.body?.getReader()
          if (!reader) throw new ApiError('500', '无法读取任务进度')
          record.startFromZero = false
          record.connection = snapshot.status === 'cancel_requested' ? 'stopping' : 'connected'
          publish()
          // 5. 字节解码与 SSE 分帧：分别处理字符字节跨片、事件文本跨片两种边界。
          const decoder = new TextDecoder()
          // buffer 只保存尚未形成完整 SSE 帧的文本，下一次读取时继续拼接。
          let buffer = ''
          // ended：收到终态/end；gap：事件序号缺失或任务不一致，需要快照恢复。
          let ended = false
          let gap = false
          try {
            while (!detached && !ended && !gap) {
              // 每次读取最多空闲 45 秒；心跳也算数据到达，会结束这次读取的计时。
              const chunk = await readWithIdleTimeout(reader, 45_000, () => new ApiError('408', '任务订阅超时'))
              // 没收到明确结束事件就断流，不能当作回复完成，交给外层重连。
              if (chunk.done) throw new ApiError('500', '任务订阅中断')
              // stream:true 让解码器保留不完整的 UTF-8 字节，例如一个中文字符被拆成两片。
              // 分帧器再按空行提取完整 SSE 事件：events 可处理，rest 留给下一次。
              const parsed = extractSseFrames(buffer + decoder.decode(chunk.value, { stream: true }))
              buffer = parsed.rest
              for (const frame of parsed.events) {
                // 分帧后才解析 data JSON，避免对半截 JSON 做解析。
                const event = JSON.parse(frame.data) as {
                  generationId?: string; seq?: number; type?: string; status?: GenerationStatus
                  content?: string; reasoning?: string; sources?: unknown; errorCode?: string
                }
                // 命名 SSE 优先用 event 字段；默认 message 事件兼容 data 中的 type。
                const type = frame.event === 'message' ? event.type : frame.event
                if (event.generationId && event.generationId !== snapshot.generationId) {
                  gap = true
                  break
                }
                // end 只有结束信号、没有序号；初始化信息和心跳不参与内容拼接及游标推进。
                if (type === 'end') { ended = true; break }
                if (!['delta', 'completed', 'cancelled', 'failed'].includes(type || '')) continue
                const seq = event.seq ?? Number(frame.id)
                // 6. 校验事件顺序：有缺口时停止追加，不能把不完整的回复当作完整进度。
                if (!Number.isSafeInteger(seq) || seq > record.snapshot!.lastSeq + 1) {
                  gap = true
                  break
                }
                // 重连可能重放已收到的事件，忽略旧序号即可避免重复拼接。
                if (seq <= record.snapshot!.lastSeq) continue
                const current = record.snapshot!
                if (type === 'delta') {
                  // 三种增量独立累计：正文/思考链拼接文字，搜索来源追加数组。
                  current.content += event.content || ''
                  current.reasoning += event.reasoning || ''
                  current.sources.push(...(normalizeSources(event.sources) || []))
                  if (current.status === 'queued') current.status = 'running'
                } else {
                  // completed/cancelled/failed 只更新终态，完整内容稍后以最终快照为准。
                  current.status = type as GenerationStatus
                  current.errorCode = event.errorCode || null
                  ended = true
                }
                // 先应用增量，再把内容和游标作为同一份记录保存。
                current.lastSeq = seq
                // 已收到有效进度，下一次连接失败从最短退避时间重新开始。
                retry = 0
                publish()
                if (ended) break
              }
            }
          } finally {
            // 本次订阅无论正常结束、序号缺口还是抛错，都释放读取器和网络连接。
            controller.abort()
            await reader.cancel().catch(() => {})
          }
          if (detached) return undefined
          if (gap) {
            // 回到外层循环重新取快照，替换内容和游标后再订阅，不重新创建任务。
            record.connection = 'reconnecting'
            publish()
            continue
          }
          // 终态事件和 end 之后仍读取最终快照；取消前已保存的增量也会在这里补齐。
          controller = new AbortController()
          adopt(await aiApi.getGeneration(snapshot.generationId, controller.signal))
          if (isGenerationTerminal(record.snapshot!.status)) return finish()
        } catch (error) {
          // 7. 错误恢复：主动退出不重连；明确的请求错误交给 UI；暂时性故障退避重试。
          if (detached) return undefined
          const status = httpStatus(error)
          if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
            // 401 需要重新登录；403/404/409 等重发也无法解决，避免无限请求。
            record.connection = 'error'
            record.error = status === 401 ? '登录已失效，请重新登录后恢复对话' : generationErrorMessage(error)
            publish()
            // 已明确拒绝的创建不会产生任务；只有网络不确定或 401 才保留原请求。
            if (!record.snapshot && status !== 401) forgetGeneration(owner, record.key)
            callbacks.onError(error)
            return undefined
          }
          record.connection = record.cancelPending ? 'stop_pending' :
            record.snapshot?.status === 'cancel_requested' ? 'stopping' : 'reconnecting'
          record.error = undefined
          publish()
          // 网络异常、超时、限流或服务端故障：等待 1、2、4、8 秒，之后最多 15 秒。
          // 离线时不启动退避计时，下一轮直接进入等待联网的分支。
          if (isOnline()) await wait(Math.min(1000 * 2 ** retry++, 15_000))
        }
      }
      return undefined
    } finally {
      // 整个跟踪过程退出时清理监听器；持久缓存保留未完成任务供下次恢复。
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
      controller?.abort()
    }
  })()

  return {
    // 8. 对外控制入口：完成等待、退出本机跟踪、请求远端停止，三者职责不同。
    promise,
    // 仅停止本机接收。唤醒 wait，确保离线或退避中的循环也能退出。
    abort: () => { detached = true; controller?.abort(); wake?.() },
    cancel: () => {
      // 保存点击停止时的快照，Store 在取消确认期间用它冻结气泡显示。
      // 如果持久化失败，恢复原状态，避免 UI 显示停止而取消意图实际未保存。
      const previous = { frozenSnapshot: record.frozenSnapshot, cancelPending: record.cancelPending, connection: record.connection }
      if (record.snapshot) record.frozenSnapshot = JSON.parse(JSON.stringify(record.snapshot)) as GenerationSnapshot
      record.cancelPending = true
      record.connection = navigator.onLine === false ? 'stop_pending' : 'stopping'
      // 保存成功才冻结 UI 和发出取消请求。
      try { publish() } catch (error) { Object.assign(record, previous); throw error }
      // 打断读取或唤醒等待，让外层循环尽快处理 cancelPending 并调用取消接口。
      controller?.abort()
      wake?.()
    },
  }
}
