const GENERIC_RPC_PATH_RE = /^(\/v\d+)?\/(api|rpc|gateway|openapi|service|invoke)\/?$/i
const RPC_BODY_KEYS = ['name', 'apiName', 'method', 'action', 'cmd', 'op', 'service', '_m'] as const

export interface RpcBodyHint {
  bodyPattern: string
  label: string
}

/**
 * 识别统一 RPC 网关（如 POST /api），从请求体中提取接口标识作为默认 Body 匹配规则，
 * 避免仅按 URL 匹配时误伤同网关下的其他业务接口。
 */
export function extractRpcBodyPattern(pathOnly: string, requestBody?: string): RpcBodyHint | null {
  if (!requestBody || !requestBody.trim()) return null
  if (!GENERIC_RPC_PATH_RE.test(pathOnly.trim())) return null

  const trimmed = requestBody.trim()

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of RPC_BODY_KEYS) {
          const val = parsed[key]
          if (typeof val === 'string' && val.trim().length > 0 && val.trim().length <= 120) {
            const cleaned = val.trim()
            return {
              bodyPattern: cleaned,
              label: cleaned
            }
          }
        }
      }
    } catch {
      // ignore non-JSON body
    }
  }

  // 支持 application/x-www-form-urlencoded 格式（如 name=user.getProfile&data=...）
  if (trimmed.includes('=')) {
    try {
      const params = new URLSearchParams(trimmed)
      for (const key of RPC_BODY_KEYS) {
        const val = params.get(key)
        if (val && val.trim().length > 0 && val.trim().length <= 120) {
          const cleaned = val.trim()
          return {
            bodyPattern: cleaned,
            label: cleaned
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return null
}
