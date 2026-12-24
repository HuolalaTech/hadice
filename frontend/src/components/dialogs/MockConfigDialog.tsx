import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { Decoration, type DecorationSet, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { json } from '@codemirror/lang-json'
import { foldAll, syntaxTree, unfoldAll } from '@codemirror/language'
import { linter, type Diagnostic, type LintSource } from '@codemirror/lint'
import {
  Check,
  CheckCircle2,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  HelpCircle,
  Plus,
  TestTube,
  Trash2,
  XCircle
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { BodySearchBar } from '@/components/network/NetworkRequestDetail'
import { copyTextToClipboard } from '@/lib/clipboard'
import { buildSearchRegex, findSearchMatches } from '@/lib/network-search'
import { MONO_FONT_FAMILY } from '@/lib/utils'
import type { MockConfig, MockRule, MockResponseMode, MockReplaceRule } from '@/types/hdc'
import { isDarkTheme } from '@/lib/theme'
import { useThemeStore } from '@/store/themeStore'

interface MockConfigDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  config: MockConfig
  onConfigChange: (config: MockConfig) => void
  initialTestUrl?: string
  initialTestBody?: string
}

const HTTP_METHODS = ['ALL', 'GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const

interface MatchTestResult {
  matched: boolean
  reason: string
}

function evaluateRuleMatch(
  rule: MockRule,
  testUrl: string,
  testBody: string
): MatchTestResult | null {
  const url = testUrl.trim()
  const urlPattern = rule.matchCondition.urlPattern.trim()
  if (!url) return null
  if (!urlPattern) return { matched: false, reason: 'URL 匹配规则为空' }

  const urlRegex = rule.matchCondition.urlRegex ?? false
  try {
    const urlMatched = urlRegex
      ? new RegExp(urlPattern, 'i').test(url)
      : url.toLowerCase().includes(urlPattern.toLowerCase())
    if (!urlMatched) {
      return { matched: false, reason: 'URL 不匹配' }
    }
  } catch {
    return { matched: false, reason: 'URL 正则语法错误' }
  }

  const bodyPattern = (rule.matchCondition.bodyPattern || '').trim()
  if (bodyPattern) {
    const bodyRegex = rule.matchCondition.bodyRegex ?? false
    const body = testBody || ''
    try {
      const bodyMatched = bodyRegex
        ? new RegExp(bodyPattern, 'i').test(body)
        : body.toLowerCase().includes(bodyPattern.toLowerCase())
      if (!bodyMatched) {
        return { matched: false, reason: 'URL 匹配，但 Body 不匹配' }
      }
    } catch {
      return { matched: false, reason: 'Body 正则语法错误' }
    }
  }

  return {
    matched: true,
    reason: bodyPattern ? 'URL 与 Body 均匹配' : 'URL 匹配成功'
  }
}

/**
 * Mock 配置弹窗组件
 */
export function MockConfigDialog({
  open,
  onOpenChange,
  config,
  onConfigChange,
  initialTestUrl,
  initialTestBody
}: MockConfigDialogProps): React.JSX.Element {
  const [localConfig, setLocalConfig] = useState<MockConfig>(config)
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null)
  const [testUrl, setTestUrl] = useState('')
  const [testBody, setTestBody] = useState('')
  const [helpOpen, setHelpOpen] = useState(false)

  // 当弹窗打开时，同步配置（只在打开时同步，避免循环更新）
  useEffect(() => {
    if (open) {
      setLocalConfig(config)
      if (initialTestUrl && config.rules.length > 0) {
        setSelectedRuleId(config.rules[config.rules.length - 1].id)
      } else if (config.rules.length > 0) {
        setSelectedRuleId(config.rules[0].id)
      } else {
        setSelectedRuleId(null)
      }
      setTestUrl(initialTestUrl || '')
      setTestBody(initialTestBody || '')
    }
  }, [open, initialTestUrl, initialTestBody])

  // 当弹窗关闭时，重置状态
  useEffect(() => {
    if (!open) {
      setLocalConfig(config)
      setHelpOpen(false)
    }
  }, [open, config])

  const getNextRuleName = useCallback((rules: MockRule[]): string => {
    const maxNum = rules.reduce((max, rule) => {
      const match = rule.name.match(/^规则(\d+)$/)
      if (match) {
        return Math.max(max, parseInt(match[1], 10))
      }
      return max
    }, 0)
    return `规则${maxNum + 1}`
  }, [])

  const generateRuleId = (): string => {
    return `mock-rule-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`
  }

  const selectedRule = selectedRuleId
    ? localConfig.rules.find((r) => r.id === selectedRuleId) ?? null
    : null

  const enabledCount = useMemo(
    () => localConfig.rules.filter((r) => r.enabled).length,
    [localConfig.rules]
  )

  const updateRule = useCallback((ruleId: string, updates: Partial<MockRule>): void => {
    setLocalConfig((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === ruleId ? { ...r, ...updates } : r))
    }))
  }, [])

  const handleAddRule = (): void => {
    const newRule: MockRule = {
      id: generateRuleId(),
      name: getNextRuleName(localConfig.rules),
      enabled: true,
      matchCondition: {
        urlPattern: '',
        urlRegex: false,
        bodyPattern: '',
        bodyRegex: false
      },
      responseMode: 'replace',
      responseConfig: {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: '',
        replaceRules: []
      }
    }
    setLocalConfig((prev) => ({
      ...prev,
      rules: [...prev.rules, newRule]
    }))
    setSelectedRuleId(newRule.id)
  }

  const handleDeleteRule = (ruleId: string): void => {
    setLocalConfig((prev) => {
      const nextRules = prev.rules.filter((r) => r.id !== ruleId)
      if (selectedRuleId === ruleId) {
        setSelectedRuleId(nextRules.length > 0 ? nextRules[0].id : null)
      }
      return { ...prev, rules: nextRules }
    })
  }

  const handleToggleRuleEnabled = (ruleId: string, enabled: boolean): void => {
    updateRule(ruleId, { enabled })
  }

  const handleSave = (): void => {
    for (const rule of localConfig.rules) {
      const trimmedUrl = rule.matchCondition.urlPattern.trim()
      if (!trimmedUrl) {
        toast.error(`规则 "${rule.name || '未命名'}" 的 URL 匹配规则不能为空`)
        setSelectedRuleId(rule.id)
        return
      }
      if (rule.matchCondition.urlRegex) {
        try {
          new RegExp(trimmedUrl)
        } catch {
          toast.error(`规则 "${rule.name || '未命名'}" 的 URL 正则表达式语法错误`)
          setSelectedRuleId(rule.id)
          return
        }
      }
      const trimmedBody = (rule.matchCondition.bodyPattern || '').trim()
      if (trimmedBody && rule.matchCondition.bodyRegex) {
        try {
          new RegExp(trimmedBody)
        } catch {
          toast.error(`规则 "${rule.name || '未命名'}" 的 Body 正则表达式语法错误`)
          setSelectedRuleId(rule.id)
          return
        }
      }
      if (rule.responseMode === 'replace' && !rule.responseConfig.body) {
        toast.warning(`规则 "${rule.name || '未命名'}" 的响应体为空，将返回空响应`)
      }
    }

    const hasEnabledRule = localConfig.rules.some((r) => r.enabled)
    const finalConfig: MockConfig = {
      ...localConfig,
      enabled: hasEnabledRule,
      rules: localConfig.rules.map((rule) => {
        const cleanedBodyPattern = (rule.matchCondition.bodyPattern || '').trim()
        const cleanedMethod = (rule.matchCondition.method || '').trim().toUpperCase()
        return {
          ...rule,
          matchCondition: {
            ...rule.matchCondition,
            urlPattern: rule.matchCondition.urlPattern.trim(),
            urlRegex: rule.matchCondition.urlRegex ?? false,
            method: cleanedMethod && cleanedMethod !== 'ALL' ? cleanedMethod : undefined,
            bodyPattern: cleanedBodyPattern || undefined,
            bodyRegex: cleanedBodyPattern ? (rule.matchCondition.bodyRegex ?? false) : undefined
          }
        }
      })
    }

    onConfigChange(finalConfig)
    toast.success('Mock 配置已保存')
    onOpenChange(false)
  }

  const handleCancel = (): void => {
    setLocalConfig(config)
    onOpenChange(false)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="w-[96vw] max-w-[96vw] h-[92vh] max-h-[92vh] flex flex-col p-0 gap-0 overflow-hidden">
          {/* 顶栏 */}
          <DialogHeader className="px-4 py-2.5 border-b flex-row items-center justify-between space-y-0 shrink-0 pr-10">
            <div className="flex items-center gap-2">
              <DialogTitle className="text-sm font-semibold">HTTP Mock 配置</DialogTitle>
              <Button
                type="button"
                data-button-id="mock-help"
                data-button-label="Mock 使用教程"
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 rounded-full text-muted-foreground hover:text-foreground"
                title="查看 Mock 使用教程"
                aria-label="查看 Mock 使用教程"
                onClick={() => setHelpOpen(true)}
              >
                <HelpCircle className="h-4 w-4" />
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums ml-1">
                已启用 {enabledCount} / {localConfig.rules.length}
              </span>
            </div>
          </DialogHeader>

          {/* 主体：左侧规则列表 + 右侧规则编辑 */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            {/* 左侧：紧凑规则列表（带列头、清晰启用状态、常驻删除按钮） */}
            <div className="w-[32%] min-w-[320px] max-w-[440px] shrink-0 flex flex-col border-r bg-muted/20 min-h-0">
              <div className="px-3 py-2 border-b flex items-center justify-between shrink-0">
                <span className="text-xs font-medium text-foreground">规则列表</span>
                <Button
                  type="button"
                  data-button-id="add-mock-rule"
                  data-button-label="新建规则"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs gap-1"
                  onClick={handleAddRule}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>新建</span>
                </Button>
              </div>

              {/* 列表列头 */}
              <div className="grid grid-cols-[44px_minmax(0,1fr)_40px] items-center gap-1.5 px-3 py-1.5 border-b bg-muted/40 text-[11px] font-medium text-muted-foreground shrink-0 select-none">
                <span className="text-center">启用</span>
                <span>规则名 / 接口</span>
                <span className="text-center">操作</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="divide-y divide-border/60">
                  {localConfig.rules.length === 0 ? (
                    <div className="px-3 py-10 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">暂无 Mock 规则</p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs gap-1"
                        onClick={handleAddRule}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>新建第一条规则</span>
                      </Button>
                    </div>
                  ) : (
                    localConfig.rules.map((rule) => {
                      const isSelected = selectedRuleId === rule.id
                      const hasBody = Boolean(rule.matchCondition.bodyPattern?.trim())
                      const methodLabel = rule.matchCondition.method?.trim().toUpperCase()
                      return (
                        <div
                          key={rule.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedRuleId(rule.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setSelectedRuleId(rule.id)
                            }
                          }}
                          className={`grid grid-cols-[44px_minmax(0,1fr)_40px] items-center gap-1.5 px-3 py-2 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-primary/10'
                              : 'hover:bg-muted/60'
                          }`}
                        >
                          {/* 启用勾选框 */}
                          <div
                            className="flex flex-col items-center justify-center gap-0.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Checkbox
                              checked={rule.enabled}
                              onCheckedChange={(checked) =>
                                handleToggleRuleEnabled(rule.id, checked === true)
                              }
                              aria-label={`启用规则 ${rule.name}`}
                            />
                            <span
                              className={`text-[10px] leading-none ${
                                rule.enabled
                                  ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                  : 'text-muted-foreground/70'
                              }`}
                            >
                              {rule.enabled ? '开' : '关'}
                            </span>
                          </div>

                          {/* 规则名 + 接口 URL + 标签 */}
                          <div className={`min-w-0 space-y-0.5 ${rule.enabled ? '' : 'opacity-65'}`}>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="text-xs font-medium text-foreground truncate flex-1"
                                title={rule.name}
                              >
                                {rule.name || '(未命名)'}
                              </span>
                              {rule.responseMode === 'override' && (
                                <span className="shrink-0 text-[10px] px-1 py-0.5 rounded bg-secondary text-secondary-foreground leading-none">
                                  局部
                                </span>
                              )}
                              {hasBody && (
                                <span
                                  className="shrink-0 font-mono text-[10px] px-1 py-0.5 rounded bg-primary/15 text-primary leading-none"
                                  title={`Body 匹配: ${rule.matchCondition.bodyPattern}`}
                                >
                                  Body
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              {methodLabel && methodLabel !== 'ALL' && (
                                <span className="shrink-0 font-mono text-[10px] font-semibold text-muted-foreground">
                                  {methodLabel}
                                </span>
                              )}
                              <span
                                className="font-mono text-[11px] text-muted-foreground break-all line-clamp-2"
                                title={rule.matchCondition.urlPattern || '(未填写 URL)'}
                              >
                                {rule.matchCondition.urlPattern || '(未填写 URL)'}
                              </span>
                            </div>
                          </div>

                          {/* 操作：常驻删除按钮 */}
                          <div className="flex items-center justify-center">
                            <Button
                              type="button"
                              data-button-id="delete-rule"
                              data-button-label="删除规则"
                              title="删除规则"
                              aria-label="删除规则"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDeleteRule(rule.id)
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </div>

            {/* 右侧：规则详情编辑 */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-background">
              {selectedRule ? (
                <MockRuleDetail
                  rule={selectedRule}
                  testUrl={testUrl}
                  testBody={testBody}
                  onRuleChange={(updates) => updateRule(selectedRule.id, updates)}
                  onTestUrlChange={setTestUrl}
                  onTestBodyChange={setTestBody}
                />
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2">
                  <p className="text-sm">选择左侧规则进行编辑</p>
                  <p className="text-xs">或点击「新建」添加一条 Mock 规则</p>
                </div>
              )}
            </div>
          </div>

          {/* 底部操作栏 */}
          <div className="px-4 py-2.5 border-t bg-muted/10 flex items-center justify-between shrink-0">
            <span className="text-xs text-muted-foreground">
              保存后自动同步到当前抓包设备，勾选即生效
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                data-button-id="cancel"
                data-button-label="取消"
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={handleCancel}
              >
                取消
              </Button>
              <Button
                type="button"
                data-button-id="save-config"
                data-button-label="保存配置"
                size="sm"
                className="h-8 px-4 text-xs"
                onClick={handleSave}
              >
                保存配置
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Mock 详细使用教程弹窗 */}
      <MockTutorialDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  )
}

/**
 * Mock 规则详情编辑组件
 */
interface MockRuleDetailProps {
  rule: MockRule
  testUrl: string
  testBody: string
  onRuleChange: (updates: Partial<MockRule>) => void
  onTestUrlChange: (url: string) => void
  onTestBodyChange: (body: string) => void
}

function MockRuleDetail({
  rule,
  testUrl,
  testBody,
  onRuleChange,
  onTestUrlChange,
  onTestBodyChange
}: MockRuleDetailProps): React.JSX.Element {
  const [showTestPanel, setShowTestPanel] = useState(false)

  const isUrlRegex = rule.matchCondition.urlRegex ?? false
  const isBodyRegex = rule.matchCondition.bodyRegex ?? false
  const currentMethod = (rule.matchCondition.method || 'ALL').toUpperCase()

  const testResult = useMemo(
    () => (showTestPanel ? evaluateRuleMatch(rule, testUrl, testBody) : null),
    [showTestPanel, rule, testUrl, testBody]
  )

  const handleMatchChange = (updates: Partial<MockRule['matchCondition']>): void => {
    onRuleChange({
      matchCondition: {
        ...rule.matchCondition,
        ...updates
      }
    })
  }

  const handleResponseModeChange = (mode: MockResponseMode): void => {
    onRuleChange({ responseMode: mode })
  }

  const handleReplaceConfigChange = (updates: Partial<MockRule['responseConfig']>): void => {
    onRuleChange({
      responseConfig: {
        ...rule.responseConfig,
        ...updates
      }
    })
  }

  const handleOverrideConfigChange = (replaceRules: MockReplaceRule[]): void => {
    onRuleChange({
      responseConfig: {
        ...rule.responseConfig,
        replaceRules
      }
    })
  }

  const handleAddReplaceRule = (): void => {
    const newRule: MockReplaceRule = {
      id: `replace-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
      pattern: '',
      replacement: ''
    }
    handleOverrideConfigChange([...(rule.responseConfig.replaceRules || []), newRule])
  }

  const handleDeleteReplaceRule = (id: string): void => {
    handleOverrideConfigChange(
      (rule.responseConfig.replaceRules || []).filter((r) => r.id !== id)
    )
  }

  const handleUpdateReplaceRule = (id: string, updates: Partial<MockReplaceRule>): void => {
    handleOverrideConfigChange(
      (rule.responseConfig.replaceRules || []).map((r) => (r.id === id ? { ...r, ...updates } : r))
    )
  }

  const handleFormatJson = (): void => {
    try {
      const parsed = JSON.parse(rule.responseConfig.body || '{}')
      handleReplaceConfigChange({ body: JSON.stringify(parsed, null, 2) })
      toast.success('JSON 格式化成功')
    } catch {
      toast.error('JSON 格式错误，无法格式化')
    }
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
      {/* 顶行：规则名称 + 响应模式切换 */}
      <div className="px-4 py-2 border-b flex items-center gap-3 shrink-0">
        <Input
          value={rule.name}
          onChange={(e) => onRuleChange({ name: e.target.value })}
          placeholder="规则名称"
          className="h-8 text-sm font-medium flex-1 min-w-0"
        />
        <div
          className="inline-flex items-center rounded-md bg-muted p-0.5 shrink-0"
          role="group"
          aria-label="响应模式"
        >
          <button
            type="button"
            onClick={() => handleResponseModeChange('replace')}
            className={`px-2.5 py-1 text-xs rounded-sm transition-colors ${
              rule.responseMode === 'replace'
                ? 'bg-background text-foreground font-medium shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            替换响应
          </button>
          <button
            type="button"
            onClick={() => handleResponseModeChange('override')}
            className={`px-2.5 py-1 text-xs rounded-sm transition-colors ${
              rule.responseMode === 'override'
                ? 'bg-background text-foreground font-medium shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            局部替换
          </button>
        </div>
      </div>

      {/* 匹配条件区：URL + Method + Body + 可折叠测试条 */}
      <div className="px-4 py-2.5 border-b bg-muted/15 space-y-2 shrink-0">
        {/* 行 1：Method + URL 匹配 */}
        <div className="flex items-center gap-2 min-w-0">
          <Select
            value={currentMethod}
            onValueChange={(value) =>
              handleMatchChange({ method: value === 'ALL' ? undefined : value })
            }
          >
            <SelectTrigger className="w-[84px] h-8 text-xs font-mono shrink-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HTTP_METHODS.map((m) => (
                <SelectItem key={m} value={m} className="text-xs font-mono">
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="relative flex-1 min-w-0">
            <Input
              value={rule.matchCondition.urlPattern}
              onChange={(e) => handleMatchChange({ urlPattern: e.target.value })}
              placeholder="URL 关键词或正则，如 https://api.example.com/v1/user"
              className="h-8 font-mono text-xs pr-14 min-w-0"
            />
            <button
              type="button"
              onClick={() => handleMatchChange({ urlRegex: !isUrlRegex })}
              title={isUrlRegex ? '当前为正则匹配，点击切换为关键词包含' : '当前为关键词包含，点击切换为正则匹配'}
              className={`absolute right-1.5 top-1/2 -translate-y-1/2 h-6 px-1.5 rounded text-[11px] font-medium transition-colors ${
                isUrlRegex
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              正则
            </button>
          </div>

          <Button
            type="button"
            data-button-id="test-url"
            data-button-label="测试匹配"
            variant={showTestPanel ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setShowTestPanel((v) => !v)}
            className="h-8 px-2.5 text-xs gap-1.5 shrink-0"
          >
            <TestTube className="h-3.5 w-3.5" />
            <span>测试</span>
          </Button>
        </div>

        {/* 行 2：Body 匹配（解决统一 /api 网关误伤问题） */}
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-[84px] shrink-0 text-xs text-muted-foreground text-right pr-1 select-none">
            Body 匹配
          </span>
          <div className="relative flex-1 min-w-0">
            <Input
              value={rule.matchCondition.bodyPattern || ''}
              onChange={(e) => handleMatchChange({ bodyPattern: e.target.value })}
              placeholder="可选：按请求体关键词过滤（如 user.getProfile，统一 /api 网关建议填写）"
              className="h-8 font-mono text-xs pr-14 min-w-0"
            />
            <button
              type="button"
              onClick={() => handleMatchChange({ bodyRegex: !isBodyRegex })}
              title={isBodyRegex ? '当前为正则匹配，点击切换为关键词包含' : '当前为关键词包含，点击切换为正则匹配'}
              className={`absolute right-1.5 top-1/2 -translate-y-1/2 h-6 px-1.5 rounded text-[11px] font-medium transition-colors ${
                isBodyRegex
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              正则
            </button>
          </div>
        </div>

        {/* 可折叠匹配测试区 */}
        {showTestPanel && (
          <div className="pt-1.5 border-t border-border/60 space-y-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-[84px] shrink-0 text-xs text-muted-foreground text-right pr-1">
                测试 URL
              </span>
              <Input
                value={testUrl}
                onChange={(e) => onTestUrlChange(e.target.value)}
                placeholder="粘贴完整请求 URL 验证是否命中"
                className="h-7 font-mono text-xs flex-1 min-w-0"
              />
              {testResult && (
                <span
                  className={`shrink-0 inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded ${
                    testResult.matched
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : 'bg-destructive/15 text-destructive'
                  }`}
                >
                  {testResult.matched ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5" />
                  )}
                  <span>{testResult.reason}</span>
                </span>
              )}
            </div>
            {(rule.matchCondition.bodyPattern?.trim() || testBody) && (
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-[84px] shrink-0 text-xs text-muted-foreground text-right pr-1">
                  测试 Body
                </span>
                <Input
                  value={testBody}
                  onChange={(e) => onTestBodyChange(e.target.value)}
                  placeholder="粘贴请求 Body 验证 Body 规则"
                  className="h-7 font-mono text-xs flex-1 min-w-0"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* 响应配置区：占满剩余高度 */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {rule.responseMode === 'replace' ? (
          <ReplaceModeConfig
            config={rule.responseConfig}
            onConfigChange={handleReplaceConfigChange}
            onFormatJson={handleFormatJson}
          />
        ) : (
          <OverrideModeConfig
            replaceRules={rule.responseConfig.replaceRules || []}
            onAddRule={handleAddReplaceRule}
            onDeleteRule={handleDeleteReplaceRule}
            onUpdateRule={handleUpdateReplaceRule}
          />
        )}
      </div>
    </div>
  )
}

/**
 * 替换模式配置组件（Body / Headers 切换，编辑器占满剩余空间）
 */
interface ReplaceModeConfigProps {
  config: MockRule['responseConfig']
  onConfigChange: (updates: Partial<MockRule['responseConfig']>) => void
  onFormatJson: () => void
}

function ReplaceModeConfig({
  config,
  onConfigChange,
  onFormatJson
}: ReplaceModeConfigProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<'body' | 'headers'>('body')

  const headersFromConfig = useMemo(() => {
    if (!config.headers || Object.keys(config.headers).length === 0) {
      return [{ key: '', value: '' }]
    }
    return Object.entries(config.headers).map(([key, value]) => ({ key, value }))
  }, [config.headers])

  const validHeaderCount = useMemo(
    () => Object.keys(config.headers || {}).filter((k) => k.trim()).length,
    [config.headers]
  )

  const [headers, setHeaders] = useState<Array<{ key: string; value: string }>>(headersFromConfig)
  const [bodyFolded, setBodyFolded] = useState(false)
  const [bodyCopied, setBodyCopied] = useState(false)
  const [bodySearchQuery, setBodySearchQuery] = useState('')
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const isInternalUpdateRef = useRef(false)
  const bodyEditorViewRef = useRef<EditorView | null>(null)

  const bodyText = config.body || ''
  const bodySearchMatches = useMemo(() => {
    if (!bodySearchQuery.trim()) return []
    return findSearchMatches(bodyText, buildSearchRegex(bodySearchQuery, false))
  }, [bodyText, bodySearchQuery])
  const bodyMatchCount = bodySearchMatches.length
  const safeActiveMatchIndex = bodyMatchCount > 0 ? activeMatchIndex % bodyMatchCount : 0

  useEffect(() => {
    setActiveMatchIndex(0)
  }, [bodySearchQuery])

  useEffect(() => {
    const view = bodyEditorViewRef.current
    if (!view || !bodySearchQuery.trim() || bodySearchMatches.length === 0) return
    const target = bodySearchMatches[safeActiveMatchIndex]
    if (!target || target.start > view.state.doc.length) return
    view.dispatch({
      effects: EditorView.scrollIntoView(target.start, { y: 'center' })
    })
  }, [bodySearchQuery, safeActiveMatchIndex, bodySearchMatches])

  const handleCopyBody = async (): Promise<void> => {
    const success = await copyTextToClipboard(bodyText)
    if (success) {
      setBodyCopied(true)
      setTimeout(() => setBodyCopied(false), 2000)
    } else {
      toast.error('复制失败')
    }
  }

  useEffect(() => {
    if (isInternalUpdateRef.current) {
      isInternalUpdateRef.current = false
      return
    }
    const configHeadersStr = JSON.stringify(headersFromConfig)
    const currentHeadersStr = JSON.stringify(headers)
    if (configHeadersStr !== currentHeadersStr) {
      setHeaders(headersFromConfig)
    }
  }, [headersFromConfig])

  const updateHeadersConfig = useCallback(
    (newHeaders: Array<{ key: string; value: string }>) => {
      isInternalUpdateRef.current = true
      const headersObj: Record<string, string> = {}
      newHeaders.forEach((h) => {
        if (h.key.trim()) {
          headersObj[h.key] = h.value
        }
      })
      onConfigChange({ headers: headersObj })
    },
    [onConfigChange]
  )

  const handleAddHeader = (): void => {
    const newHeaders = [...headers, { key: '', value: '' }]
    setHeaders(newHeaders)
    updateHeadersConfig(newHeaders)
  }

  const handleRemoveHeader = (index: number): void => {
    const newHeaders = headers.filter((_, i) => i !== index)
    setHeaders(newHeaders.length > 0 ? newHeaders : [{ key: '', value: '' }])
    updateHeadersConfig(newHeaders)
  }

  const handleHeaderChange = (index: number, field: 'key' | 'value', value: string): void => {
    const newHeaders = headers.map((h, i) => (i === index ? { ...h, [field]: value } : h))
    setHeaders(newHeaders)
    updateHeadersConfig(newHeaders)
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
      {/* 紧凑响应子栏：Body / Headers 切换 + 状态码 */}
      <div className="px-4 py-1.5 border-b flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('body')}
            className={`px-2.5 py-1 text-xs rounded-md transition-colors ${
              activeTab === 'body'
                ? 'bg-secondary text-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
            }`}
          >
            响应体 (Body)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('headers')}
            className={`px-2.5 py-1 text-xs rounded-md transition-colors inline-flex items-center gap-1.5 ${
              activeTab === 'headers'
                ? 'bg-secondary text-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
            }`}
          >
            <span>响应头 (Headers)</span>
            {validHeaderCount > 0 && (
              <span className="text-[10px] tabular-nums px-1.5 py-0.25 rounded-full bg-muted text-muted-foreground">
                {validHeaderCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-xs text-muted-foreground">状态码</span>
          <Input
            type="number"
            value={config.statusCode || 200}
            onChange={(e) =>
              onConfigChange({ statusCode: parseInt(e.target.value, 10) || 200 })
            }
            min={100}
            max={599}
            className="w-[72px] h-7 text-xs font-mono text-center px-1.5"
          />
        </div>
      </div>

      {/* 内容区 */}
      {activeTab === 'body' ? (
        <div className="flex-1 flex flex-col min-w-0 min-h-0 p-3">
          <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden rounded-md border border-border bg-card">
            <div className="flex flex-wrap items-center gap-1 px-2 py-1 border-b border-border bg-muted/30 shrink-0">
              <Button
                type="button"
                data-button-id="copy-body"
                data-button-label="复制 Body"
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 shrink-0"
                onClick={() => void handleCopyBody()}
                title="复制"
                aria-label="复制 Body"
              >
                {bodyCopied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                type="button"
                data-button-id="format-json"
                data-button-label="格式化 JSON"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={onFormatJson}
              >
                格式化 JSON
              </Button>
              <Button
                type="button"
                data-button-id={bodyFolded ? 'expand-all' : 'collapse-all'}
                data-button-label={bodyFolded ? '全部展开' : '全部折叠'}
                variant="outline"
                size="sm"
                className="h-7 w-7 p-0"
                title={bodyFolded ? '全部展开' : '全部折叠'}
                aria-label={bodyFolded ? '全部展开' : '全部折叠'}
                onClick={() => {
                  const view = bodyEditorViewRef.current
                  if (!view) return
                  if (bodyFolded) {
                    unfoldAll(view)
                    setBodyFolded(false)
                  } else {
                    foldAll(view)
                    setBodyFolded(true)
                  }
                }}
              >
                {bodyFolded ? (
                  <ChevronsUpDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronsDownUp className="h-3.5 w-3.5" />
                )}
              </Button>
              <BodySearchBar
                value={bodySearchQuery}
                onChange={setBodySearchQuery}
                matchCount={bodyMatchCount}
                activeIndex={safeActiveMatchIndex}
                onPrev={() =>
                  setActiveMatchIndex((prev) => (prev - 1 + bodyMatchCount) % bodyMatchCount)
                }
                onNext={() => setActiveMatchIndex((prev) => (prev + 1) % bodyMatchCount)}
              />
              <Button
                type="button"
                data-button-id="clear"
                data-button-label="清空"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs ml-auto text-muted-foreground hover:text-foreground"
                onClick={() => onConfigChange({ body: '' })}
              >
                清空
              </Button>
            </div>
            <JsonBodyEditor
              value={bodyText}
              onChange={(e) => onConfigChange({ body: e.target.value })}
              onCreateEditor={(view) => {
                bodyEditorViewRef.current = view
              }}
              searchQuery={bodySearchQuery}
              activeMatchIndex={safeActiveMatchIndex}
              className="flex-1 min-h-0"
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {headers.map((header, index) => (
            <div key={index} className="flex items-center gap-2 min-w-0">
              <Input
                value={header.key}
                onChange={(e) => handleHeaderChange(index, 'key', e.target.value)}
                placeholder="Header 名称，如 Content-Type"
                className="flex-1 h-8 text-xs font-mono min-w-0"
              />
              <Input
                value={header.value}
                onChange={(e) => handleHeaderChange(index, 'value', e.target.value)}
                placeholder="Header 值"
                className="flex-1 h-8 text-xs font-mono min-w-0"
              />
              <Button
                type="button"
                data-button-id="remove-header"
                data-button-label="删除响应头"
                title="删除响应头"
                aria-label="删除响应头"
                variant="ghost"
                size="sm"
                onClick={() => handleRemoveHeader(index)}
                className="h-8 w-8 p-0 shrink-0 text-muted-foreground hover:text-destructive"
              >
                <XCircle className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            data-button-id="add-header"
            data-button-label="添加响应头"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs gap-1"
            onClick={handleAddHeader}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加响应头</span>
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * 局部替换（Override）模式配置组件
 */
interface OverrideModeConfigProps {
  replaceRules: MockReplaceRule[]
  onAddRule: () => void
  onDeleteRule: (id: string) => void
  onUpdateRule: (id: string, updates: Partial<MockReplaceRule>) => void
}

function OverrideModeConfig({
  replaceRules,
  onAddRule,
  onDeleteRule,
  onUpdateRule
}: OverrideModeConfigProps): React.JSX.Element {
  const [testText, setTestText] = useState('')
  const [showTest, setShowTest] = useState(false)

  const previewResult = useMemo(() => {
    if (!showTest || !testText) return ''
    let next = testText
    for (const r of replaceRules) {
      if (!r.pattern) continue
      try {
        next = next.replace(new RegExp(r.pattern, 'g'), r.replacement)
      } catch {
        return '[正则表达式语法错误]'
      }
    }
    return next
  }, [showTest, testText, replaceRules])

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="px-4 py-1.5 border-b flex items-center justify-between shrink-0">
        <span className="text-xs text-muted-foreground">
          发送真实请求后，按顺序用正则替换响应体内容（未命中字段原样透传）
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant={showTest ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 px-2 text-xs gap-1"
            onClick={() => setShowTest((v) => !v)}
          >
            <TestTube className="h-3.5 w-3.5" />
            <span>预览替换</span>
          </Button>
          <Button
            type="button"
            data-button-id="add-replace-rule"
            data-button-label="添加替换规则"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs gap-1"
            onClick={onAddRule}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加规则</span>
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {replaceRules.length === 0 ? (
          <div className="border border-dashed rounded-md p-6 text-center space-y-2">
            <p className="text-xs text-muted-foreground">暂无局部替换规则</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              onClick={onAddRule}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加第一条替换规则</span>
            </Button>
          </div>
        ) : (
          replaceRules.map((rule, index) => (
            <div key={rule.id} className="flex items-center gap-2 rounded-md border p-2 bg-card">
              <span className="text-[11px] font-mono text-muted-foreground w-5 text-center shrink-0">
                #{index + 1}
              </span>
              <Input
                value={rule.pattern}
                onChange={(e) => onUpdateRule(rule.id, { pattern: e.target.value })}
                placeholder='查找正则，如 "status":\s*0'
                className="flex-1 h-8 font-mono text-xs min-w-0"
              />
              <span className="text-xs text-muted-foreground shrink-0">→</span>
              <Input
                value={rule.replacement}
                onChange={(e) => onUpdateRule(rule.id, { replacement: e.target.value })}
                placeholder='替换为，如 "status": 1'
                className="flex-1 h-8 font-mono text-xs min-w-0"
              />
              <Button
                type="button"
                data-button-id="delete-replace-rule"
                data-button-label="删除替换规则"
                title="删除替换规则"
                aria-label="删除替换规则"
                variant="ghost"
                size="sm"
                onClick={() => onDeleteRule(rule.id)}
                className="h-8 w-8 p-0 shrink-0 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))
        )}

        {showTest && (
          <div className="grid grid-cols-2 gap-2 pt-2 border-t">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">测试原始响应</label>
              <Textarea
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                placeholder='{"status": 0, "data": {}}'
                className="font-mono text-xs min-h-[88px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">替换后预览</label>
              <Textarea
                readOnly
                value={previewResult}
                placeholder="替换结果将实时显示在这里"
                className="font-mono text-xs min-h-[88px] bg-muted/30"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Mock 详细使用教程弹窗
 */
function MockTutorialDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[90vw] max-w-[660px] max-h-[85vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 py-3 border-b shrink-0">
          <DialogTitle className="text-sm font-semibold">HTTP Mock 使用教程</DialogTitle>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="px-5 py-4 space-y-5 text-xs leading-relaxed text-foreground">
            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">快速上手</h3>
              <ol className="list-decimal pl-4 space-y-1 text-muted-foreground">
                <li>
                  在抓包列表中右键任意请求选择 <span className="text-foreground font-medium">Mock 此请求</span>（会自动带出 URL、方法与响应体），或在左侧点击 <span className="text-foreground font-medium">新建</span>。
                </li>
                <li>勾选规则前的复选框启用该规则，编辑匹配条件与期望响应。</li>
                <li>点击右下角 <span className="text-foreground font-medium">保存配置</span>，配置会立即下发到当前抓包设备并生效。</li>
              </ol>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">URL 匹配规则</h3>
              <p className="text-muted-foreground">
                默认使用<span className="text-foreground font-medium">关键词包含匹配</span>（不区分大小写），只要请求 URL 中包含该片段即命中。点击输入框右侧的 <span className="text-foreground font-medium">正则</span> 可切换为正则表达式匹配。
              </p>
              <div className="rounded-md border bg-muted/30 p-2.5 font-mono text-[11px] space-y-1">
                <div><span className="text-muted-foreground">关键词示例：</span>/v1/order/detail</div>
                <div><span className="text-muted-foreground">正则示例：</span>https://api\.example\.com/v\d+/order/\d+</div>
              </div>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">统一网关接口（如 /api）务必使用 Body 匹配</h3>
              <p className="text-muted-foreground">
                如果多个业务接口共用同一个 URL（例如 <code className="font-mono text-foreground">POST https://xxx.com/api</code>），仅靠 POST 请求体里的字段（如 <code className="font-mono text-foreground">name</code> / <code className="font-mono text-foreground">method</code>）区分接口，切勿只配 URL：否则同网关下的所有接口都会被同一条 Mock 拦截，导致页面解析报错或后续请求中断。
              </p>
              <div className="rounded-md border bg-muted/30 p-2.5 font-mono text-[11px] space-y-1">
                <div><span className="text-muted-foreground">Method：</span>POST</div>
                <div><span className="text-muted-foreground">URL 匹配：</span>api.example.com/api</div>
                <div><span className="text-muted-foreground">Body 匹配：</span>user.getProfile</div>
              </div>
              <p className="text-muted-foreground">
                提示：右键抓包记录生成 Mock 时，若检测到 <code className="font-mono text-foreground">/api</code> 等通用网关路径，工具会自动从请求体提取接口名填入 Body 匹配。
              </p>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">替换响应 vs 局部替换</h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-md border p-2.5 space-y-1">
                  <div className="font-medium text-foreground">替换响应（Replace）</div>
                  <p className="text-muted-foreground">
                    短路不发真实网络请求，直接返回你配置的状态码、响应头和响应体。适合构造异常状态或完整静态数据。
                  </p>
                </div>
                <div className="rounded-md border p-2.5 space-y-1">
                  <div className="font-medium text-foreground">局部替换（Override）</div>
                  <p className="text-muted-foreground">
                    先请求真实服务端，再按正则替换响应体中的局部字段；未命中的接口响应原样透传，风险更低。
                  </p>
                </div>
              </div>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">常见问题排查</h3>
              <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
                <li>
                  <span className="text-foreground font-medium">规则未生效：</span>确认左侧复选框已勾选、点击了「保存配置」，并可用 <span className="text-foreground font-medium">测试</span> 按钮核对 URL 与 Body 是否命中。
                </li>
                <li>
                  <span className="text-foreground font-medium">同域名下其他接口异常：</span>检查 URL 是否过于宽泛，建议加上更具体的路径或配置 <span className="text-foreground font-medium">Body 匹配</span>。
                </li>
                <li>
                  <span className="text-foreground font-medium">JSON 解析报错：</span>留意编辑器内的红线报错提示，点击「格式化 JSON」可快速校验语法。
                </li>
              </ul>
            </section>
          </div>
        </div>

        <div className="px-5 py-2.5 border-t bg-muted/10 flex justify-end shrink-0">
          <Button
            type="button"
            size="sm"
            className="h-8 px-4 text-xs"
            onClick={() => onOpenChange(false)}
          >
            知道了
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const mockLocalSearchMark = Decoration.mark({ class: 'cm-local-search-match' })
const mockLocalSearchActiveMark = Decoration.mark({ class: 'cm-local-search-active' })

function buildMockBodySearchHighlightExtension(
  localQuery: string,
  activeLocalIndex: number
): Extension {
  if (!localQuery.trim()) return []

  const buildDecorations = (view: EditorView): DecorationSet => {
    const docText = view.state.doc.toString()
    const matches = findSearchMatches(docText, buildSearchRegex(localQuery, false))
    const builder = new RangeSetBuilder<Decoration>()
    const safeIdx = matches.length > 0 ? activeLocalIndex % matches.length : 0
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i]
      if (m.end > m.start) {
        builder.add(
          m.start,
          m.end,
          i === safeIdx ? mockLocalSearchActiveMark : mockLocalSearchMark
        )
      }
    }
    return builder.finish()
  }

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.decorations = buildDecorations(update.view)
        }
      }
    },
    { decorations: (v) => v.decorations }
  )
}

interface JsonBodyEditorProps {
  value: string
  onChange: (event: { target: { value: string } }) => void
  onCreateEditor?: (view: EditorView) => void
  searchQuery?: string
  activeMatchIndex?: number
  className?: string
}

function JsonBodyEditor({
  value,
  onChange,
  onCreateEditor,
  searchQuery = '',
  activeMatchIndex = 0,
  className
}: JsonBodyEditorProps): React.JSX.Element {
  const mode = useThemeStore((s) => s.mode)
  const extensions = useMemo<Extension[]>(
    () => [
      json(),
      linter(preciseJsonLinter()),
      jsonEditorOverflowTheme,
      EditorView.lineWrapping,
      buildMockBodySearchHighlightExtension(searchQuery, activeMatchIndex)
    ],
    [searchQuery, activeMatchIndex]
  )

  return (
    <div className={`min-w-0 w-full overflow-hidden ${className || ''}`}>
      <CodeMirror
        value={value}
        height="100%"
        width="100%"
        maxWidth="100%"
        theme={isDarkTheme(mode) ? 'dark' : 'light'}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: true,
          searchKeymap: false
        }}
        extensions={extensions}
        onChange={(nextValue) => onChange({ target: { value: nextValue } })}
        onCreateEditor={onCreateEditor}
        placeholder='{"code": 200, "message": "Mock Response", "data": {}}'
        className="h-full w-full max-w-full min-w-0 text-xs font-mono"
      />
    </div>
  )
}

const jsonEditorOverflowTheme = EditorView.theme({
  '&': {
    height: '100%',
    width: '100%',
    maxWidth: '100%',
    minWidth: '0',
    overflow: 'hidden',
    fontSize: '12px',
    fontFamily: MONO_FONT_FAMILY
  },
  '.cm-editor': {
    height: '100%',
    width: '100%',
    maxWidth: '100%',
    minWidth: '0'
  },
  '& .cm-scroller': {
    maxWidth: '100%',
    overflowX: 'hidden',
    overflowY: 'auto',
    fontFamily: MONO_FONT_FAMILY,
    lineHeight: '1.5'
  },
  '& .cm-content': {
    width: '100%',
    minWidth: '0',
    fontFamily: MONO_FONT_FAMILY
  },
  '& .cm-gutters': {
    fontFamily: MONO_FONT_FAMILY
  },
  '& .cm-line': {
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere'
  },
  '.cm-local-search-match': {
    backgroundColor: 'rgba(168, 85, 247, 0.28)',
    borderRadius: '2px'
  },
  '.cm-local-search-active': {
    backgroundColor: '#9333ea',
    color: '#ffffff',
    fontWeight: '600',
    borderRadius: '2px',
    boxShadow: '0 0 0 1px #c084fc'
  }
})

function preciseJsonLinter(): LintSource {
  return (view): Diagnostic[] => {
    const text = view.state.doc.toString()
    if (!text.trim()) {
      return []
    }

    try {
      JSON.parse(text)
      return []
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }

      const nativePosition = getJsonParseErrorPosition(error.message, view.state.doc)
      const syntaxPosition = nativePosition ?? getJsonSyntaxErrorPosition(view.state)
      const from = Math.max(0, Math.min(syntaxPosition ?? 0, view.state.doc.length))
      const to = Math.min(Math.max(from + 1, from), view.state.doc.length)

      return [
        {
          from,
          to,
          message: error.message,
          severity: 'error'
        }
      ]
    }
  }
}

function getJsonParseErrorPosition(
  message: string,
  doc: { length: number; line: (lineNumber: number) => { from: number } }
): number | null {
  let match = message.match(/at position (\d+)/)
  if (match) {
    return Math.min(Number(match[1]), doc.length)
  }

  match = message.match(/at line (\d+) column (\d+)/)
  if (match) {
    const line = doc.line(Number(match[1]))
    return Math.min(line.from + Number(match[2]) - 1, doc.length)
  }

  return null
}

function getJsonSyntaxErrorPosition(state: Parameters<typeof syntaxTree>[0]): number | null {
  const cursor = syntaxTree(state).cursor()

  do {
    if (cursor.type.isError) {
      if (cursor.from !== cursor.to) {
        return cursor.from
      }
      return Math.max(0, Math.min(cursor.from, state.doc.length))
    }
  } while (cursor.next())

  return null
}
