import { useEffect, useRef, useState, type JSX } from 'react'
import {
  AlertCircle,
  Clock,
  Download,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Link2,
  Loader2,
  QrCode,
  Upload,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { formatFileSize } from '@/lib/format'
import { validateInstallPackageUrl } from '@/lib/install-url'
import { decodeQrFromBlob, extractHttpUrl, pickClipboardImage } from '@/lib/qr-decode'
import type { InstallPlatform, InstallSourceType } from '@/types/install'

interface PropsInstallSourcePicker {
  readonly platform: InstallPlatform
  readonly sourceType: InstallSourceType
  readonly url: string
  readonly selectedFile: string | null
  readonly fileSize?: number | null
  readonly fileModifiedTime?: string | null
  readonly extractedHapPath?: string | null
  readonly isParsing: boolean
  readonly parseError: string | null
  readonly isInstalling: boolean
  readonly isUrlWorking: boolean
  readonly isDragging?: boolean
  readonly onSourceTypeChange: (sourceType: InstallSourceType) => void
  readonly onUrlChange: (url: string) => void
  readonly onSelectFile: () => void
  readonly onInstall: () => void
  readonly onDownload: (url?: string) => void
  readonly onOpenExtractedFolder?: () => void
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.readAsDataURL(blob)
  })
}

export function InstallSourcePicker({
  platform,
  sourceType,
  url,
  selectedFile,
  fileSize,
  fileModifiedTime,
  extractedHapPath,
  isParsing,
  parseError,
  isInstalling,
  isUrlWorking,
  isDragging = false,
  onSourceTypeChange,
  onUrlChange,
  onSelectFile,
  onInstall,
  onDownload,
  onOpenExtractedFolder
}: PropsInstallSourcePicker): JSX.Element {
  const [isDecodingQr, setIsDecodingQr] = useState(false)
  const [qrPreview, setQrPreview] = useState<string | null>(null)
  const decodingQrRef = useRef(false)

  const handleSourceTypeChange = (value: string): void => {
    onSourceTypeChange(value as InstallSourceType)
  }

  const urlError = url.trim() ? validateInstallPackageUrl(url, platform) : null
  const isLocalBusy = isParsing || isInstalling
  const canDownloadUrl =
    !isUrlWorking && !isDecodingQr && url.trim().length > 0 && urlError === null

  useEffect(() => {
    if (sourceType !== 'url') setQrPreview(null)
  }, [sourceType])

  useEffect(() => {
    if (sourceType !== 'url' || isUrlWorking) return
    const onPaste = (event: ClipboardEvent): void => {
      const file = pickClipboardImage(event)
      if (!file || decodingQrRef.current) return
      event.preventDefault()
      decodingQrRef.current = true
      setIsDecodingQr(true)
      void (async () => {
        try {
          const preview = await readBlobAsDataUrl(file)
          setQrPreview(preview)
          const payload = await decodeQrFromBlob(file)
          if (!payload) {
            toast.error('未识别到二维码')
            return
          }
          const recognizedUrl = extractHttpUrl(payload)
          if (!recognizedUrl) {
            toast.error('二维码不是 HTTP/HTTPS 链接')
            return
          }
          onUrlChange(recognizedUrl)
          const recognizedError = validateInstallPackageUrl(recognizedUrl, platform)
          if (recognizedError) {
            toast.error(recognizedError)
            return
          }
          toast.success('已识别安装包链接，开始下载安装')
          onDownload(recognizedUrl)
        } catch (error: unknown) {
          toast.error(error instanceof Error ? error.message : '二维码识别失败')
        } finally {
          decodingQrRef.current = false
          setIsDecodingQr(false)
        }
      })()
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [isUrlWorking, onDownload, onUrlChange, platform, sourceType])

  const formatHint =
    platform === 'android'
      ? '.apk / .zip / .gz / .7z / .tar'
      : '.hap / .hsp / .har / .zip / .gz / .7z / .tar'

  const placeholder =
    platform === 'android'
      ? '粘贴安装包链接，如 https://cdn.example/app.apk'
      : '粘贴安装包链接，如 https://cdn.example/app.hap'

  return (
    <Tabs value={sourceType} onValueChange={handleSourceTypeChange} className="space-y-3">
      {/* 顶部模式切换栏：紧凑左对齐分段 + 右侧支持格式提示 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>
          <TabsTrigger value="local" disabled={isUrlWorking} className="gap-1.5">
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            本地文件
          </TabsTrigger>
          <TabsTrigger value="url" className="gap-1.5">
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            安装包链接
          </TabsTrigger>
        </TabsList>

        <span className="text-xs text-muted-foreground font-mono">
          支持 {formatHint}
        </span>
      </div>

      {/* 本地文件：未选时为整合可点击拖放区；已选时收敛为单行文件条 + 唯一主操作「安装应用」 */}
      <TabsContent value="local" className="mt-0">
        {!selectedFile ? (
          <div
            data-file-drop-target
            role="button"
            tabIndex={0}
            aria-label="选择或拖放安装包"
            onClick={() => {
              if (!isLocalBusy && !isUrlWorking) onSelectFile()
            }}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !isLocalBusy && !isUrlWorking) {
                e.preventDefault()
                onSelectFile()
              }
            }}
            className={cn(
              'group flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-surface-subtle/60 px-6 py-10 text-center transition-colors duration-150 cursor-pointer',
              'hover:border-primary/60 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              isDragging && 'border-primary bg-primary/10 ring-2 ring-primary/30',
              (isLocalBusy || isUrlWorking) && 'pointer-events-none opacity-60'
            )}
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
              <Upload className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                拖放安装包到此处，或点击选择本地文件
              </p>
              <p className="text-xs text-muted-foreground">
                
              </p>
            </div>
            <Button data-button-id="select-package" data-button-label="选择安装包"
              type="button"
              variant="outline"
              size="default"
              className="mt-1 gap-1.5"
              disabled={isLocalBusy || isUrlWorking}
              onClick={(e) => {
                e.stopPropagation()
                onSelectFile()
              }}
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              选择安装包
            </Button>
          </div>
        ) : (
          <div
            data-file-drop-target
            className={cn(
              'rounded-lg border border-border bg-surface-subtle/50 p-3 space-y-2.5 transition-colors',
              isDragging && 'border-primary bg-primary/10'
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    className="font-mono text-ui font-medium text-foreground break-all leading-snug"
                    title={selectedFile}
                  >
                    {selectedFile}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {typeof fileSize === 'number' && fileSize > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <HardDrive className="h-3 w-3" aria-hidden="true" />
                        {formatFileSize(fileSize)}
                      </span>
                    )}
                    {fileModifiedTime && (
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        {fileModifiedTime}
                      </span>
                    )}
                    {extractedHapPath && onOpenExtractedFolder && (
                      <button data-button-id="open-extracted-folder" data-button-label="打开解压目录"
                        type="button"
                        onClick={onOpenExtractedFolder}
                        className="inline-flex items-center gap-1 font-mono text-blue-600 dark:text-blue-400 hover:underline truncate max-w-full"
                        title={`点击打开解压目录：${extractedHapPath}`}
                      >
                        <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">打开解压目录</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button data-button-id="change-file" data-button-label="更换文件"
                  type="button"
                  variant="outline"
                  size="default"
                  onClick={onSelectFile}
                  disabled={isLocalBusy || isUrlWorking}
                  className="gap-1.5"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  更换文件
                </Button>
                <Button data-button-id="install-app" data-button-label="安装应用"
                  type="button"
                  size="default"
                  onClick={onInstall}
                  disabled={isInstalling || isUrlWorking || isParsing}
                  className="gap-1.5"
                >
                  {isInstalling ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      正在安装...
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      安装应用
                    </>
                  )}
                </Button>
              </div>
            </div>

            {isParsing && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground pt-1 border-t border-border/60">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
                正在解析安装包信息...
              </div>
            )}
            {parseError && (
              <div className="flex items-center gap-2 text-xs text-destructive pt-1 border-t border-border/60">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{parseError}</span>
              </div>
            )}
          </div>
        )}
      </TabsContent>

      {/* 安装包链接：单行输入 + 主操作按钮同行对齐 + 轻量二维码粘贴提示 */}
      <TabsContent value="url" className="mt-0 space-y-2.5">
        <div className="flex items-center gap-2">
          <Input
            type="url"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canDownloadUrl) {
                event.preventDefault()
                onDownload()
              }
            }}
            placeholder={placeholder}
            aria-label="安装包链接"
            aria-invalid={urlError !== null}
            disabled={isDecodingQr || isUrlWorking}
            className="flex-1 min-w-0 font-mono"
          />
          <Button data-button-id="download-and-install" data-button-label="下载并安装"
            type="button"
            size="default"
            onClick={() => onDownload()}
            disabled={!canDownloadUrl}
            aria-busy={isUrlWorking}
            className="gap-1.5 shrink-0"
          >
            {isUrlWorking ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                下载并安装中...
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载并安装
              </>
            )}
          </Button>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span
            className={cn(
              'inline-flex items-center gap-1.5',
              isDecodingQr && 'text-primary font-medium'
            )}
          >
            <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {isDecodingQr
              ? '正在识别剪贴板二维码…'
              : '支持 ⌘V / Ctrl+V 直接粘贴二维码图片，识别后自动下载安装'}
          </span>
          {selectedFile && !isUrlWorking && (
            <Button data-button-id="reinstall-current" data-button-label="重新安装当前包"
              type="button"
              variant="ghost"
              size="sm"
              onClick={onInstall}
              disabled={isInstalling}
              className="h-6 px-2 text-xs text-primary hover:text-primary"
            >
              {isInstalling ? '安装中...' : '重新安装当前包'}
            </Button>
          )}
        </div>

        {urlError && (
          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {urlError}
          </p>
        )}

        {parseError && (
          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {parseError}
          </p>
        )}

        {qrPreview && (
          <div className="flex items-center gap-3 rounded-md border border-border bg-surface-subtle/60 p-2">
            <img
              src={qrPreview}
              alt="粘贴的二维码"
              className="h-16 w-16 shrink-0 rounded border border-border bg-white object-contain"
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">已粘贴二维码</p>
              <p
                className="truncate font-mono text-xs text-muted-foreground"
                title={url || undefined}
              >
                {url.trim() || (isDecodingQr ? '识别中…' : '未识别到链接')}
              </p>
            </div>
            <Button data-button-id="clear-qr-preview" data-button-label="清除二维码预览"
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              disabled={isDecodingQr || isUrlWorking}
              onClick={() => setQrPreview(null)}
              aria-label="清除二维码预览"
              title="清除预览"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </TabsContent>
    </Tabs>
  )
}
