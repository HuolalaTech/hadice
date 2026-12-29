import type { MenuItemId } from './menu'

export interface HelpSection {
  title: string
  content: string | string[] // 字符串或字符串数组（每个元素一行）
  isList?: boolean // 是否作为列表渲染
}

export interface HelpTableRow {
  label: string
  sophon: string
  hiprofiler: string
  arkhook?: string
}

export interface HelpSectionWithTable extends HelpSection {
  table?: HelpTableRow[]
}

export interface HelpFaq {
  question: string
  answer: string
}

export interface HelpContent {
  description: string
  sections: (HelpSection | HelpSectionWithTable)[]
  faqs: HelpFaq[]
}

export const helpContentMap: Record<MenuItemId, HelpContent> = {
  'web-peek': {
    description:
      '网页看看：在应用内用独立 WebView 真导航打开链接（不受禁嵌影响），默认桌面尺寸；可用悬浮工具条切移动端视口、DevTools、系统浏览器。本面板支持「独立窗口打开」与「帮助」。历史存本机 localStorage。',
    sections: [
      {
        title: '基本用法',
        content: [
          '1. 标题旁按钮：独立窗口打开本面板；「?」打开本页帮助',
          '2. 输入网址 →「应用内打开」→ 内容窗（默认 PC）+ 右上角悬浮工具条',
          '3. 工具条默认收起；展开后切机型/打开等会立即再收起；切到其它 App 时自动隐藏',
          '4. 「DevTools」/「系统浏览器」；内容窗快捷键 Ctrl+Shift+B、F12',
          '5. 历史可再次打开或删除 / 清空'
        ],
        isList: true
      },
      {
        title: '限制说明',
        content:
          '仅 http/https。内容为独立 WebView 真导航（非 iframe）。macOS WebContent 允许明文 http。正式包 macOS Inspector 可能不可用。最多 30 条历史。'
      }
    ],
    faqs: [
      {
        question: '本面板和内容窗有什么区别？',
        answer:
          '本面板用来输入地址、看历史，可像其它功能一样独立窗口打开。内容窗是真正加载网页的 WebView；悬浮工具条贴在内容窗右上角。'
      },
      {
        question: '系统浏览器能开、Hadice 打不开 http://IP？',
        answer:
          '多为 macOS ATS：WKWebView 默认禁明文 http。需使用开启 NSAllowsArbitraryLoadsInWebContent 的构建；改 Info.plist 后请完整重启/重装应用。'
      }
    ]
  },
  'handy-tools': {
    description: '与设备无关的离线小工具集合：JSON、Diff、简易 Postman、正则、编码/哈希、颜色、二维码、Crontab、随机密码、UUID/ID 生成、时间戳。二维码解码支持手动选择、Ctrl+V 粘贴、拖拽图片。各工具最后输入存 localStorage。',
    sections: [
      { title: '基本用法', content: ['1. 左侧选工具，右侧直接操作', '2. 简易 Postman 经 Go 后端转发绕过 WebView CORS，仅 http/https、30s 超时、响应截断 2MB', '3. 简易 Postman 点「解析参数」可把链接 Query 拆成键值表，支持复制 JSON 与单项值', '4. 简易 Postman 打开「请求历史」时收起其他面板，关闭后按原状态展开；每条记录可复制链接', '5. 二维码解码为本地图片解析，不上传'], isList: true },
      { title: '限制说明', content: 'Diff 为行级 LCS，超 2000 行停止；Crontab 逐分钟扫描未来 1 年求下 5 次执行。' }
    ],
    faqs: [{ question: '数据会上传吗？', answer: '除简易 Postman 主动发送的请求外，全部本地处理；输入仅存本机 localStorage。' }]
  },
  'app-layout': {
    description:
      '应用布局可选择已安装应用的 Ability/Activity，启动后抓取当前页控件树，并在截图上高亮选中节点。',
    sections: [
      {
        title: '基本用法',
        content: [
          '1. 左侧选择应用，再选 Ability（鸿蒙）或 Activity（安卓）',
          '2. 点「启动并抓取」：先拉起页面，再 dump 布局树并截图',
          '3. 或先手动打开目标页，点「抓取当前前台页」',
          '4. 点击树节点可在截图上显示红色 bounds 框'
        ],
        isList: true
      },
      {
        title: '限制说明',
        content:
          '依赖系统 Accessibility / uitest，Flutter、自绘 Canvas、游戏、部分 WebView 可能树不完整。安全窗可能 dump 失败。'
      }
    ],
    faqs: [
      {
        question: '如何从正式版去掉本功能？',
        answer:
          '将 frontend/src/modules/appLayout/enabled.ts 中 APP_LAYOUT_ENABLED 设为 false；或删除 modules/appLayout、AppLayoutPage、backend/applayout、app_applayout.go 并去掉菜单项。'
      }
    ]
  },
  'device-overview': {
    description:
      '设备总览页面提供已连接设备的全局视图，展示设备基本信息、系统存储、电池状态等关键数据。',
    sections: [
      {
        title: '查看设备信息',
        content:
          '连接设备后，页面自动展示设备名称、型号、系统版本、序列号等基本信息。点击右上角"刷新"按钮可手动更新数据。'
      },
      {
        title: '存储与电池',
        content:
          '页面下方展示设备存储使用情况（总量/已用/可用）和电池状态（电量、充电状态、温度等）。'
      },
      {
        title: '多设备管理',
        content:
          '当连接多台设备时，通过顶部的设备选择下拉框切换当前操作的设备。支持同时连接鸿蒙和安卓设备。'
      }
    ],
    faqs: [
      {
        question: '为什么设备信息显示不完整？',
        answer: '请确保设备已正确连接并授权调试。尝试拔插USB线并重新授权，然后展开右上角的设备下拉框刷新列表。'
      }
    ]
  },

  performance: {
    description:
      '性能监控页面提供设备 CPU、内存、FPS、网络流量等关键性能指标的实时可视化监控。',
    sections: [
      {
        title: 'CPU 监控',
        content:
          '实时展示设备的 CPU 总体使用率。可以观察到 CPU 占用峰值，判断是否存在 CPU 密集型操作。'
      },
      {
        title: '内存监控',
        content:
          '展示设备的总内存、已用内存、可用内存和内存使用率曲线。'
      },
      {
        title: 'FPS 监控',
        content:
          '实时显示当前屏幕的帧率。'
      },
      {
        title: '网络监控',
        content:
          '展示设备的网络上传和下载流量曲线。'
      }
    ],
    faqs: [
      {
        question: '监控数据多久刷新一次？',
        answer: '性能数据默认每3秒刷新一次。你可以在页面设置中调整采样间隔。'
      },
      {
        question: '性能监控会影响设备性能吗？',
        answer: '性能监控本身对设备的资源消耗非常小，不会对正常测试造成明显影响。'
      }
    ]
  },

  process: {
    description:
      '进程管理页面展示设备上运行的所有进程列表，支持查看进程详情、搜索过滤和结束进程。',
    sections: [
      {
        title: '进程列表',
        content:
          '页面展示所有正在运行的进程，包括进程名、PID、CPU 占用、内存占用等信息。支持按名称或 PID 搜索过滤。'
      },
      {
        title: '结束进程',
        content: '选中目标进程后，点击"强制结束"按钮可以终止该进程。请谨慎操作，系统关键进程无法被终止。'
      }
    ],
    faqs: [
      {
        question: '结束进程后应用自动重启了？',
        answer: '某些系统应用或服务被结束后会自动重启，这是系统自我保护机制，属于正常行为。'
      },
      {
        question: '为什么有些进程无法终止？',
        answer: '部分底层系统进程无权限终止，仅支持终止用户运行的APP进程。'
      }
    ]
  },

  'app-manager': {
    description:
      '应用管理页面展示设备上安装的所有应用列表，支持查看应用详情、卸载应用、清除应用数据等操作。',
    sections: [
      {
        title: '应用列表',
        content:
          '展示所有已安装的应用，包括应用名、包名、版本号、安装时间等信息。支持按名称或包名搜索，可筛选系统应用和第三方应用。'
      },
      {
        title: '应用操作',
        content:
          '选中应用后可以执行：查看应用详情（权限、签名等）、卸载应用、清除应用数据、强制停止应用等操作。'
      }
    ],
    faqs: [
      {
        question: '应用列表加载很慢？',
        answer: '首次加载需要读取所有应用信息，应用较多时可能需要几秒。'
      }
    ]
  },

  'app-install': {
    description:
      '应用安装页面支持通过快速安装 APK（安卓）或 HAP（鸿蒙）安装包到设备上。',
    sections: [
      {
        title: '拖拽安装',
        content:
          '将 APK/HAP 文件直接拖拽到页面的安装区域即可展示安装包信息，然后可点击安装。'
      },
      {
        title: '选择文件安装',
        content: '点击"选择文件"按钮，在文件对话框中选择要安装的安装包文件。'
      },
      {
        title: '链接安装',
        content:
          '支持输入 HTTP/HTTPS 安装包链接（含 OSS/CDN 签名参数，如 ?Expires=…&Signature=…），也可在「安装包链接」面板按 ⌘V / Ctrl+V 粘贴二维码图片，识别出链接后自动下载安装。Android 支持 .apk，以及包含 apk 的 .zip/.gz/.tar 等压缩包（会自动解压检测）；HarmonyOS 支持 .hap、.hsp、.har、.zip、.gz、.7z、.tar 等。路径无后缀时，会按响应头 Content-Disposition 或重定向后的最终地址识别文件名。点击「下载并解析」后会自动安装，过程中按钮变为圆形加载，页面其余操作仍可用。制品站 301/302 到对象存储的地址会自动跟随。'
      },
      {
        title: '安装历史',
        content: [
          '右上角「安装历史」会收起安装区并展开完整列表，点历史面板上的「关闭」可还原。历史仅按 Android 和 HarmonyOS 两个平台分类，每个平台最多保留 50 条。',
          '本地安装只记录原文件路径，不拷贝缓存；原文件删除后无法重新安装。',
          '链接安装会缓存下载包，重新安装不二次下载；删除/清空历史时会回收无引用的链接缓存。'
        ],
        isList: true
      }
    ],
    faqs: [
      {
        question: '鸿蒙安装包安装失败怎么办？',
        answer:
          '鸿蒙系统仅支持安装经过华为签名认证的应用安装包，且设备 UDID 需要在开发者证书中注册。如需安装自定义应用，请联系鸿蒙 APP 开发者获取签名服务。'
      },
      {
        question: '支持后台安装吗？',
        answer: '安装过程需要保持页面开启，安装完成后可以切换到其他页面。'
      },
      {
        question: '可以覆盖安装吗？',
        answer: '可以。如果设备上已存在同包名的应用，会进行覆盖安装，但签名必须一致。'
      }
    ]
  },

  screenshot: {
    description:
      '投屏截屏页面支持将手机屏幕实时投射到电脑，并提供截屏保存、录屏等功能，方便演示和问题记录。',
    sections: [
      {
        title: '实时投屏',
        content:
          '点击"开始投屏"按钮后，手机屏幕画面会实时显示在页面上。支持鼠标点击操作手机，实现远程控制。'
      },
      {
        title: '截图功能',
        content:
          '投屏过程中可以随时点击"截图"按钮捕获当前画面，截图会自动保存到本地。支持在历史记录中查看和管理截图。'
      },
      {
        title: '录屏功能',
        content:
          '点击"开始录屏"按钮可以录制设备屏幕，录制完成后自动保存为视频文件。适合录制 Bug 复现过程。'
      },
      {
        title: '投屏设置',
        content:
          '可以在设置中调整投屏画质、帧率等参数。画质越高延迟可能越大，建议根据实际情况调整。左右面板可折叠，中间拖动条可调宽度。投屏开始后点画面，可用电脑键盘输入；控制条可把电脑剪贴板发到手机，或从手机取回。安卓设备连接后默认自动双向同步剪贴板，底栏可关闭。鸿蒙暂不支持系统剪贴板读写。'
      }
    ],
    faqs: [
      {
        question: '投屏画面黑屏？',
        answer: '请确保设备屏幕处于亮屏状态。部分应用可能禁止截屏投屏，这是应用自身的安全策略。'
      },
      {
        question: '投屏失败？',
        answer: '可以尝试多点几次投屏按钮，或者重启Hadice再试。'

      },
      {
        question: '截图保存在哪里？',
        answer: '截图和录屏默认保存在 ~/Documents/Hadice/screenshot，可以在历史列表中右键选择"打开所在文件夹"。'
      }
    ]
  },

  'multi-demo': {
    description:
      '多机演示：在同一面板勾选最多 3 台已连接设备同时投屏，鸿蒙与安卓可混投。每台画面可独立点击、拖动和滚轮操作。',
    sections: [
      {
        title: '基本用法',
        content: [
          '1. 连接设备后打开「多机演示」，默认勾选最多 3 台已连接设备',
          '2. 点状态栏旁的刷新图标重新扫描已连接设备；勾选或取消设备即可增减画面，满 3 台后需先取消一台才能换机',
          '3. 点「收起设备」可藏起勾选栏，给投屏画面更多高度；再点「展开设备」恢复',
          '4. 点「开始演示」后各格投屏；失败时可点该格「投屏」重试',
          '5. 在对应画面上点击、拖动、滚轮，指令只发给这一台设备',
          '6. 每格右侧按钮：返回、Home、音量、电源、旋转，只作用于该格设备'
        ],
        isList: true
      },
      {
        title: '注意',
        content:
          '同一台设备不要同时在「投屏截屏」、AI 自动化或独立窗口里再开一路投屏，后停的一方会把另一方掐掉。多机演示默认高清画质，三路同时开比单机更吃 USB 和解码。'
      }
    ],
    faqs: [
      {
        question: '可以混投鸿蒙和安卓吗？',
        answer: '可以。每格按该设备自己的平台投屏和操控。'
      },
      {
        question: '为什么点画面没反应？',
        answer: '确认该格已经投屏成功。部分应用禁止截屏投屏，这是应用自身的安全策略。'
      }
    ]
  },

  'file-transfer': {
    description:
      '文件传输页面支持在电脑和设备之间双向传输文件，提供可视化的文件浏览器，操作直观方便。',
    sections: [
      {
        title: '文件浏览',
        content:
          '左右双栏布局，左侧为设备文件系统，右侧为电脑文件系统。可以分别浏览和导航不同目录。两侧可折叠，中间拖动条可调宽度。'
      },
      {
        title: '上传文件到设备',
        content:
          '在左侧选择要传输的文件或文件夹，点击传输按钮或直接拖拽到右侧面板即可上传到设备。'
      },
      {
        title: '从设备下载文件',
        content:
          '在右侧选择设备上的文件，点击下载按钮或拖拽到左侧面板即可下载到电脑。'
      },
      {
        title: '常用目录快捷访问',
        content: '提供设备常用目录的快捷入口（如 Download、DCIM 等），方便快速定位目标目录。'
      }
    ],
    faqs: [
      {
        question: '无法访问某些设备目录？',
        answer: '部分系统目录需要 root 权限才能访问，普通调试模式只能访问应用沙箱目录和公共目录。'
      },
      {
        question: '传输中断了怎么办？',
        answer: '传输中断后需要重新传输，暂不支持断点续传。建议大文件传输时避免操作设备。'
      }
    ]
  },

  'system-logs': {
    description:
      '系统日志页面实时展示设备的系统日志（Logcat/Hilog），支持按级别、关键词、进程等条件过滤，帮助你快速定位问题。',
    sections: [
      {
        title: '实时日志流',
        content:
          '点击"开始监听"按钮后，日志会实时滚动显示。支持暂停/恢复滚动，方便查看特定时间段内的日志。'
      },
      {
        title: '日志过滤',
        content:
          '提供多种过滤方式：按日志级别（Verbose/Debug/Info/Warn/Error）、按关键词搜索、按进程 PID 过滤、按标签 Tag 过滤。'
      },
      {
        title: '日志搜索',
        content: '在搜索框中输入关键词可以高亮匹配的日志条目，支持正则表达式搜索。'
      }
    ],
    faqs: [
      {
        question: '日志量太大怎么办？',
        answer: '使用过滤功能只查看感兴趣的日志。按级别过滤到 Warn 或 Error 可以大幅减少日志量，也可以按包名过滤只看特定应用的日志。'
      },
      {
        question: '为什么看不到某个应用的日志？',
        answer: '请确认过滤条件没有排除该应用的日志。鸿蒙设备使用 Hilog 系统，安卓设备使用 Logcat，两者的日志格式略有不同。'
      }
    ]
  },

  'network-capture': {
    description:
      '鸿蒙抓包支持三种模式：Sophon 模式、HiProfiler 模式和 ArkHook 模式。',
    sections: [
      {
        title: 'Sophon 模式',
        content: [
          '基于 @hll/Sophon 库的 HTTP 抓包，支持实时展示和 Mock 功能。',
          '使用步骤：',
          '• 目标 APP 需集成 @hll/Sophon 库',
          '• 在Hadice的网络请求页面点击"开始抓包"，等待提示"TCP 服务器已启动"',
          '• 在目标鸿蒙APP中开启 Sophon 悬浮窗的 HTTP 流量转发开关',
          '',
          'Mock 配置：在Hadice的网络请求页面点击"配置 Mock"，添加 Mock 规则，拦截匹配的请求并返回自定义响应。需要勾选"启用此规则"才能生效。'
        ],
        isList: true
      },
      {
        title: 'HiProfiler 模式',
        content: [
          '基于 HarmonyOS 系统级 HiProfiler 的 HTTP 抓包，无需在鸿蒙APP中集成额外库，但要求应用是可调试应用。注意：系统底层不上报 POST Request Body，且响应体超过 64 KiB 会被截断。',
          '使用步骤：',
          '• 在进程选择器中选择目标应用（仅显示可调试且正在运行的应用）',
          '• 点击"开始抓包"',
          '• 操作鸿蒙APP 触发网络请求，请求会显示在列表中',
          '',
        ],
        isList: true
      },
      {
        title: 'ArkHook 模式',
        content: [
          '基于 ArkTS 运行时动态 Hook（@ohos.net.http / @ohos.net.rcp）的无侵入抓包：免集成 SDK、免 CA 证书、免配置代理，可实时捕获完整 POST Request Body 与未截断的 Response Body。',
          '使用步骤：',
          '• 在进程选择器中选择目标应用（需使用 debug 证书签名且正在运行）',
          '• 点击"开始抓包"，Hadice 会通过调试通道短暂注入 Hook 后立即释放调试器',
          '• 操作鸿蒙APP 触发网络请求，完整请求/响应体将实时显示在列表中',
          '• 点击"停止抓包"自动卸载 Hook 并恢复原始方法',
          '',
        ],
        isList: true
      },
      {
        title: '模式对比',
        content: '',
        table: [
          { label: '前置条件', sophon: 'APP 需集成 @hll/Sophon 库', hiprofiler: 'debug 签名应用', arkhook: 'debug 签名应用' },
          { label: 'POST 请求体', sophon: '✓ 完整', hiprofiler: '✗ 系统未上报', arkhook: '✓ 完整' },
          { label: '实时展示', sophon: '✓ 实时', hiprofiler: '系统批量上报，尾批可能延迟', arkhook: '✓ 实时（TCP 推送）' },
          { label: 'Mock 支持', sophon: '✓ ', hiprofiler: '✗ ', arkhook: '✓ 替换 / 覆盖' },
          { label: '数据来源', sophon: 'APP 层 Axios Hook', hiprofiler: '系统 NetStack Profiler', arkhook: 'ArkTS 运行时 Hook（http / rcp）' },
          { label: '额外操作', sophon: '需开启 Sophon 悬浮窗转发', hiprofiler: '无需额外操作', arkhook: '无需额外操作（不占调试器）' }
        ]
      },
    ],
    faqs: [
      {
        question: 'HiProfiler 模式为什么看不到目标应用？',
        answer:
          'HiProfiler 模式只显示 debug 签名且正在运行的应用。请确认：\n• 应用使用 debug 证书签名\n• 应用正在运行中（进程存活）'
      },
      {
        question: 'Sophon 模式抓不到请求？',
        answer:
          '请依次检查：\n• 目标 APP 是否已集成 Sophon 库\n• Sophon 悬浮窗中 HTTP 流量转发是否已开启\n• 电脑端是否已点击"开始抓包"并显示服务器已启动'
      },
      {
        question: 'HiProfiler 模式首次开始抓包失败？',
        answer:
          '首次启动时需要重启设备上的 hiprofilerd 服务，可能需要等待几秒。如果持续失败，请断开设备重连后再试。'
      },
      {
        question: 'Mock 规则不生效？',
        answer:
          'Mock 功能支持 Sophon 模式和 ArkHook 模式（HiProfiler 模式不支持）。请确认：\n• 已切换到 ArkHook 或 Sophon 模式\n• 规则已勾选"启用此规则"\n• URL 匹配规则正确（可使用正则表达式）\n• 抓包功能处于开启状态'
      },
    ]
  },

  'cache-extract': {
    description:
      '数据提取：同一面板用水滴滑块切换「缓存」和「数据库」。缓存读取 Debug 应用沙箱里的 Preferences / SharedPreferences；数据库拉取 SQLite 快照，只读查看表并执行 SELECT / PRAGMA。',
    sections: [
      {
        title: '缓存',
        content: [
          '1. 连接设备，安装并打开目标 Debug 包（鸿蒙需 Debug 签名；安卓需 debuggable）',
          '2. 选择应用，点「提取缓存」',
          '3. 表格显示文件、Key、Value，可搜索、复制',
          '4. 每行可编辑 Value 或删除该 Key；勾选多行后可批量删除。确认框默认勾选「完成后启动应用」，写回后会自动拉起该应用',
          '5. 搜索支持多个筛选值：输入后回车确认，可继续添加；命中任一即显示。点标签 × 可单删。搜索词按设备分别记住：下次打开仍在；点搜索框可点选该设备的历史，可单删；右侧 × 一键清空当前搜索',
          '6. 点行内星星收藏 Key；「全部 / 只看收藏」切换列表。收藏按设备分开保存',
          '7. Value 若是 JSON，点一下可格式化；再点一次收起。点编辑时会自动格式化'
        ],
        isList: true
      },
      {
        title: '数据库',
        content: [
          '1. 在应用框里搜索应用名或包名，点选应用后拉取快照。搜索词会按设备记住，历史可单条删除',
          '2. 左侧选库，上方选表查看数据。数据库列表和数据面板可折叠，中间拖动条可调宽度，双击还原',
          '3. 悬停单元格可复制该列值，同时写入电脑和手机剪贴板。JSON 值点击可格式化，再点一次收起',
          '4. 底部可执行只读 SQL，或导出当前结果为 CSV'
        ],
        isList: true
      },
      {
        title: '限制说明',
        content:
          '缓存只处理已落盘的 XML KV。鸿蒙 XML 模式需应用 flush 后才是最新快照。正式签名包、MMKV / GSKV 二进制库不展示。set 类型可删除，暂不支持编辑。数据库仅 Debug / debuggable 包，库文件可以没有 .db 后缀，加密库无法打开，单库超过 50MB 会跳过，当前只读。'
      }
    ],
    faqs: [
      {
        question: '提取失败或列表为空？',
        answer:
          '鸿蒙：确认应用是 Debug 签名且已启动。安卓：确认是 debuggable 包。正式包系统不允许进入沙箱。'
      }
    ]
  },

  'track-log': {
    description:
      '数据埋点（鸿蒙 / 安卓统一面板）：接收 Debug 包埋点镜像（左 event 名 / 右 JSON）。不走抓包，也不依赖外部日志站。',
    sections: [
      {
        title: '使用步骤',
        content: [
          '1. 开始监听前可改端口（默认 8888）；点「开始监听」后本机打开 ws://127.0.0.1:端口/ws/log',
          '2. Debug 包调试页打开「埋点镜像」，host 填 127.0.0.1:同一端口',
          '3. USB 已连接时自动反转设备该端口（鸿蒙 hdc rport / 安卓 adb reverse）',
          '4. 操作 APP，左侧出现埋点名，右侧看 JSON，可复制节点'
        ],
        isList: true
      },
      {
        title: '和抓包的区别',
        content:
          '抓包页不负责埋点。本页吃 APP 已有镜像通道（method=TRACK），鸿蒙与安卓共用同一套面板。'
      }
    ],
    faqs: [
      {
        question: '为什么一直空？',
        answer:
          '确认：Hadice 已开始监听；APP 是 Debug 包且打开了埋点镜像；host 是 127.0.0.1:8888；状态栏「设备连接」大于 0。若刚改绑/重开监听，多数 Debug 包不会自动重连，需开关埋点镜像或重启 APP。'
      },
      {
        question: '改绑设备后要重启 APP 吗？',
        answer:
          '正常。Hadice 只负责本机 8888 与端口反转；APP 侧 WebSocket 一般在启动/打开镜像时连一次。改绑会断旧连接，请看状态栏「设备连接」：为 0 就开关镜像或重启 APP。'
      },
      {
        question: '端口被占用？',
        answer:
          '默认 8888。被占用时可在开始监听前改端口，或关掉本机其它占用该端口的埋点/日志工具；APP host 须与所选端口一致。'
      },
      {
        question: '为什么有的埋点只有名称、右侧是空 {}？',
        answer:
          '若名称像接口名（如 consignee_order_entrance），多半是业务 API 的 ?_m= 被误收；现已只认 method=TRACK / 旧 sensors.track.local。真埋点右侧应有 event/properties。仍空时控制台搜 [TrackLog] empty data。'
      }
    ]
  },

  'android-network-capture': {
    description:
      '安卓抓包通过 JVMTI Agent 与 WebView CDP 并行采集 OkHTTP、Cronet、GNet 和 WebView 请求，实时展示请求与响应，并支持 Replace Mock。仅支持 debuggable 应用。',
    sections: [
      {
        title: '开始抓包',
        content: [
          '使用步骤：',
          '• 通过 USB 连接 Android 设备，并确认设备已授权调试',
          '• 在进程选择框中选择目标 debuggable 应用',
          '• 点击"开始抓包"，Hadice 会自动推送并附加 JVMTI Agent',
          '• 操作目标 App 触发网络请求，请求会实时显示在列表中',
          '• 如果目标 App 已经启动但抓不到请求，可杀掉 App 后重新开始抓包'
        ],
        isList: true
      },
      {
        title: '使用 Mock',
        content: [
          'Mock 用于让匹配的请求不访问真实服务器，直接返回你配置的状态码、响应头和响应体。',
          'WebView 仅支持 Replace 模式；命中规则后由 CDP 直接返回配置响应，不会发送真实请求。',
          '配置方式一：点击工具栏的"Mock"按钮，手动新增规则。',
          '配置方式二：在请求列表中右键目标请求，选择"mock该请求"',
          '编辑规则时，确认 URL 匹配规则能匹配完整请求 URL；可在"测试URL"中验证匹配结果。',
          '勾选左侧规则启用框后，点击"保存配置"。抓包中保存会立即同步到 Android Agent 与 WebView CDP 会话。',
        ],
        isList: true
      },
      {
        title: '前提条件',
        content: [
          '目标应用必须是 debuggable（android:debuggable="true"）。',
          '支持 OkHTTP3、org.chromium.net Cronet、gnet.android:gnet-cronet 3.0.3，以及启用了调试能力的 Android WebView。',
          'WebView 通过 Chromium DevTools Protocol 采集，响应体最多保留前 1 MiB；Mock 仅处理 Replace 规则。',
          '设备需通过 USB 连接并启用调试授权。',
          'Mock 能力依赖当前抓包 Agent 连接状态，停止抓包或 App 进程退出后需要重新开始抓包。'
        ],
        isList: true
      }
    ],
    faqs: [
      {
        question: '为什么抓不到请求？',
        answer:
          '请确认：\n• 目标应用是 debuggable 的\n• 请求经过 OkHTTP、Cronet、GNet 或 Android WebView\n• 设备已通过 USB 连接并授权调试\n• 已选择正确的目标进程\n• App 在开始抓包后重新触发了网络请求'
      },
      {
        question: '支持 HTTPS 抓包吗？',
        answer: '支持。OkHTTP、Cronet、GNet 在应用层采集，WebView 通过 CDP 采集，都可以查看 HTTPS 的明文请求和响应；响应体最多保留前 1 MiB。'
      },
      {
        question: 'Mock 规则不生效？',
        answer:
          '请确认：\n• 已勾选对应规则左侧的启用框\n• 已点击"保存配置"\n• 抓包处于开启状态，且 Android Agent 已连接\n• URL 匹配规则能匹配完整请求 URL，可使用"测试URL"验证\n• WebView 规则使用的是 Replace 模式\n• 修改规则后如果 App 进程已重启，需要重新开始抓包并等待配置推送'
      },
    ]
  },

  'system-info': {
    description:
      '系统信息页面展示设备的详细系统属性信息，包括硬件信息、系统版本、编译信息等，方便了解设备完整配置。',
    sections: [
      {
        title: '系统属性',
        content:
          '展示设备的所有系统属性（类似 Android 的 Build 类信息和鸿蒙的系统参数），包括品牌、型号、CPU 架构、屏幕分辨率等。'
      },
      {
        title: '搜索过滤',
        content: '支持在属性列表中搜索关键词，快速定位感兴趣的属性项。'
      }
    ],
    faqs: [
    ]
  },

  'hdc-shell': {
    description:
      '终端命令页面提供一个交互式终端环境，可以直接执行 Shell 命令，适合高级调试场景。',
    sections: [
      {
        title: '交互式终端',
        content:
          '页面提供一个完整的终端环境（基于 xterm.js），可以输入和执行 HDC/ADB Shell 命令。'
      },
      {
        title: '快捷命令',
        content:
          '可以将常用的命令保存为快捷命令，下次使用时一键执行。'
      },
      {
        title: '鸿蒙与安卓命令',
        content:
          '鸿蒙设备使用 HDC Shell 命令（基于 hdc 工具），安卓设备使用 ADB Shell 命令（基于 adb 工具）。'
      }
    ],
    faqs: [
      {
        question: '终端无响应怎么办？',
        answer: '尝试断开并重新连接设备，然后重新打开终端。如果问题持续，可以在快捷操作中点击"重启终端"。'
      },
      {
        question: '执行某些命令提示权限不足？',
        answer: '部分系统命令需要 root 权限才能执行，普通调试模式下无法使用这些命令。'
      }
    ]
  },

  'ai-automation': {
    description:
      'AI 自动化页面利用大语言模型（LLM）驱动设备自动执行操作，支持通过自然语言描述任务，AI 会自动规划并执行点击、滑动等操作。',
    sections: [
      {
        title: '配置 AI',
        content:
          '首次使用需要在设置中配置 API 密钥。目前支持智谱 AI 的 GLM 模型。在智谱 AI 开放平台申请免费的 API Key 后到设置填入即可。'
      },
      {
        title: '创建自动化任务',
        content:
          '在对话输入框中用自然语言描述你想执行的操作，例如"回到桌面找到微信打开并发送消息给张三"。AI 会自动分析当前屏幕并执行操作。'
      },
      {
        title: '操作记录',
        content:
          'AI 执行的每一步操作都会实时显示在对话中，包括点击位置、滑动方向、输入内容等。你可以随时暂停或取消正在执行的任务。'
      },
      {
        title: '使用建议',
        content:
          '描述任务时尽量具体明确，AI 会根据当前屏幕内容进行判断。建议在任务开始前先回到设备桌面，确保屏幕状态清晰。'
      }
    ],
    faqs: [
      {
        question: 'AI 操作不准确怎么办？',
        answer:
          '描述任务时尽量详细，包含具体的操作步骤和目标元素。'
      },
      {
        question: 'API Key 在哪里获取？',
        answer:
          '访问智谱 AI 开放平台 [https://bigmodel.cn/usercenter/proj-mgmt/apikeys]，注册账号后在控制台点击"添加新的 API Key"即可获取免费额度。'
      }
    ]
  },

}

export function getHelpContent(menuId: string): HelpContent | undefined {
  return helpContentMap[menuId as MenuItemId]
}
