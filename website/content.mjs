// Printable, offline help for the invited Windows pilot. The English and Chinese
// editions share the same section IDs so language switching preserves deep links.
export function guide(t, version) {
  return [
    {
      id: "install",
      icon: "download",
      title: t("安装和更新", "Install and update"),
      items: [
        [
          t("向邀请人领取安装包", "Get the installer from your host"),
          t(
            "本轮只邀请少量 Windows x64 用户。安装包名为 LeysenaAI_" +
              version +
              "_x64-setup.exe。网站不收集报名信息，也不提供公开下载。使用前，请向邀请人核对来源、版本与 SHA-256 校验值。",
            "This pilot is for invited Windows x64 users. Request LeysenaAI_" +
              version +
              "_x64-setup.exe from your host. This site has no public download or signup. Confirm the source, version and SHA-256 checksum before use.",
          ),
        ],
        [
          t("安装前检查", "Before installing"),
          t(
            "这份预览版未做数字签名。若系统阻止运行，请暂停并联系邀请人核实，不要关闭系统防护。安装时可选简体中文或英文。桌面版需要 Microsoft Edge WebView2 运行时。",
            "The preview is unsigned. If Windows blocks it, stop and check with your host. Keep system protections on. Choose Simplified Chinese or English during installation. The app requires Microsoft Edge WebView2.",
          ),
        ],
        [
          t("已有旧版时", "If you already use LeysenaAI"),
          t(
            "先退出旧版并单独备份原工作区。旧版数据迁移用「设置 → 数据管理 → 导入旧版数据」。新版的 .leysena 文件请用「恢复到新副本」。安装语言和应用界面语言可分别选择。",
            "Exit the previous app and back up its workspace separately. For legacy data, use Settings → Data → Import old workspace. Use Restore a copy for .leysena files. Installer language and app language are independent.",
          ),
        ],
        [
          t("检查新版", "Check for a release"),
          t(
            "在「设置 → 帮助与反馈」选择手动检查、每天检查或自动检查并下载。默认只手动检查。应用向项目的 GitHub Releases 查询公开正式版。若没有可用版本，请向邀请人确认。安装前会校验文件大小和 SHA-256，再由你确认打开安装包。",
            "Open Settings → Help & feedback. Manual checks are the default. Daily checks and automatic downloads are optional. The app checks the project’s public stable GitHub Releases. If no release is visible, contact your host. Size and SHA-256 are verified before you confirm opening the installer.",
          ),
        ],
      ],
    },
    {
      id: "connect",
      icon: "connect",
      title: t("连接模型", "Connect a model"),
      items: [
        [
          t("选择服务和授权方式", "Choose a provider and method"),
          t(
            "进入「设置 → 模型连接 → 添加连接」。使用已有的 API、受支持的账号或本机服务。只填写你信任的服务地址。使用第三方网关时，请确认实际接收请求的服务。",
            "Open Settings → Connections → Add connection. Use your own API, a supported sign-in or a local service. Only enter trusted addresses. Check who receives requests if you choose a gateway.",
          ),
        ],
        [
          t("先做不生成内容的自检", "Check without generating a reply"),
          t(
            "展开「连接自检与功能支持」。检查客户端只查找程序，不登录。检查网络只向基础地址发出不带模型密钥的 HEAD 请求。401、403 可能是服务要求授权，404、405 可能是地址或方法不支持。收到响应不代表可以生成内容。",
            "Open Connection check & features. A client check only locates the program. A network check sends a HEAD request without a model key to the base URL. HTTP 401 or 403 can indicate authorization is needed. HTTP 404 or 405 can indicate a wrong path or unsupported method. A response does not prove the model can generate.",
          ),
        ],
        [
          t("选择你的模型", "Select your model"),
          t(
            "填写服务提供的模型 ID，或从可用列表选择。只有明确同意后才使用「测试 API 连接」，它会发送测试消息，可能扣费。「保存并使用」后可以从输入框旁的模型名切换。",
            "Enter the provider’s model ID or choose one from the catalog. Test API connection sends a message after confirmation and may cost money. Select Save and use. Switch models beside the composer.",
          ),
        ],
        [
          t("配置专用工具", "Connect another service for tools"),
          t(
            "在「设置 → 工具与权限」为搜索、数据分析、绘图或语音单独选 API。有些型号不能看图、绘图或计算。使用智能工具可能增加模型调用，多个服务可以分别计费。",
            "Assign separate APIs under Settings → Tools & permissions for search, data analysis, images or voice. Some models lack vision, image creation or compute. Automatic tool selection may add requests and each service may charge separately.",
          ),
        ],
      ],
    },
    {
      id: "sample",
      icon: "message",
      title: t("第一次对话和导出", "First chat and export"),
      items: [
        [
          t("只用虚构材料试用", "Start with fictional data"),
          t(
            "点击新手引导的「填入示例」，应用先生成草稿。可以在「设置 → 帮助与反馈」重新显示引导。也可以复制下面的示例，检查内容和服务费用后再发送。",
            "Insert a sample from the guide. It stays in your draft until you send it. Replay the guide from Settings → Help & feedback. You can also copy the sample below. Review the prompt and provider charges before sending.",
          ),
        ],
        [
          t("核对结果再导出", "Review and export"),
          t(
            "Enter 发送，Shift + Enter 换行。收到回复后核对负责人和日期。点击「查看与导出」或「查看成果」，选择 PDF、Word 或适用的格式。导出文件保存到你选择的位置，需另行保管。",
            "Enter sends and Shift + Enter inserts a line break. Check the owners and dates in the reply. Open View and export or View artifact and choose PDF, Word or another available format. Keep a separate copy of files you save outside the app.",
          ),
        ],
      ],
    },
    {
      id: "permission",
      icon: "shield",
      title: t("项目、网页与定时任务", "Projects, browsing and schedules"),
      items: [
        [
          t("先保留「请求批准」", "Keep approval prompts on"),
          t(
            "将项目绑定到一个测试目录。只授权必要的操作，检查目标文件与命令。命令输出和读取的源码可能发送到模型。撤销仅覆盖受支持的项目文件改动，不能撤销命令、网页提交和发布。",
            "Use a test directory for your first project and keep Ask before acting. Review paths and commands. Source text and command output can go to the model. Undo covers supported file edits only. It cannot reverse commands, form submissions or publishing.",
          ),
        ],
        [
          t("在右侧浏览，按需使用 Chrome", "Browse on the right or use Chrome"),
          t(
            "手动打开网页与授权 AI 读取网页分开处理。Windows 上直接导出 Stitch 需要 Chrome 已登录、目标项目可用，并允许页面下载。保持项目标签页打开，检查下载目录。无需向聊天发送密码、验证码或密钥。",
            "Manual browsing and allowing AI to read a page are separate actions. Direct Stitch export on Windows requires a signed-in Chrome session, an accessible project and downloads allowed. Keep its tab open and verify the download folder. Never share passwords, sign-in codes or keys in chat.",
          ),
        ],
        [
          t("安排执行时间", "Schedule a run"),
          t(
            "选择支持计划的连接、任务要求、首次时间和重复周期。只有应用运行时才会调度，错过的计划最多补跑一次。启用的任务可能自动产生费用。试用结束后请暂停不再需要的计划。",
            "Choose a supported connection, instructions, start time and recurrence. The app must run for schedules to execute. Missed runs are caught up once at most. Enabled jobs can incur automatic charges. Pause unused schedules after the trial.",
          ),
        ],
      ],
    },
    {
      id: "backup",
      icon: "archive",
      title: t("备份和恢复工作区", "Back up and restore"),
      items: [
        [
          t("创建私密备份", "Make a private backup"),
          t(
            "等待运行任务和网页导出结束。在「设置 → 数据管理 → 创建备份」选择工作区之外的新文件名。备份未加密，包含聊天、附件、资料、成果、网页导出和连接配置。请保存在受保护的位置，不要作为反馈发送。",
            "Wait for tasks and web exports to finish. Choose Settings → Data → Create backup and select a new name outside the workspace. The unencrypted file includes chats, attachments, library content, artifacts, web exports and connection settings. Store it privately. Never send it as feedback.",
          ),
        ],
        [
          t("只恢复可信文件", "Restore only trusted files"),
          t(
            "选择「恢复到新副本」，打开自己创建的 .leysena 文件。通过校验后重启应用。新副本会暂停计划，解除项目目录和默认会员账号绑定，恢复「请求批准」。请核对各客户端的登录状态，重新设置密钥和代理，再启用任务。",
            "Choose Restore a copy and open your own .leysena file. Restart after verification. The copy pauses schedules, unlinks project folders and the default subscription account, and restores approval prompts. Check client sign-ins and re-enter keys and proxy settings before enabling tasks.",
          ),
        ],
        [
          t("切回原工作区", "Switch back"),
          t(
            "在数据管理中选择原工作区，重启后切回。两个副本的数据不会合并。原工作区的权限和已启用计划会重新生效。请另外备份项目源码、独立下载及保存到外部的文件。",
            "Select the original workspace under Data and restart. The two workspaces do not merge. Previous permissions and enabled schedules resume. Back up source directories, independent downloads and external files separately.",
          ),
        ],
      ],
    },
    {
      id: "feedback",
      icon: "help",
      title: t("排查问题与反馈", "Troubleshooting and feedback"),
      items: [
        [
          t("连接有响应但不能聊天", "The endpoint responds but chat fails"),
          t(
            "核对连接方式、模型 ID、基础地址、协议、代理、访问地区和可用额度。使用本机服务请先启动它并加载模型。重置思考和速度选项后再次检查。",
            "Check method, model ID, base URL, protocol, proxy, region and allowance. Start local services and load a model first. Reset reasoning and speed options and check again.",
          ),
        ],
        [
          t(
            "为什么功能显示为需另绑 API？",
            "Why does a feature require another API?",
          ),
          t(
            "当前连接可能只提供文字能力，或没有提供该工具需要的接口。请查阅功能对照表。实时语音当前需要 OpenAI 官方 API，客户端账号连接不执行后台定时任务。",
            "The current connection might be text-only or lack the required endpoint. See the comparison page. Live voice currently requires the official OpenAI API. Client sign-ins using ACP cannot run background schedules.",
          ),
        ],
        [
          t("向邀请人提交问题", "Report a problem to your host"),
          t(
            "打开「设置 → 帮助与反馈 → 生成诊断报告」。先查看内容，再复制反馈模板或保存报告。补充复现步骤、预期结果和实际现象，手动交给邀请人。请勿附上密钥、完整聊天记录、工作区备份或包含隐私的截图。",
            "Open Settings → Help & feedback → Generate report. Review it before copying the feedback template or saving the report. Include steps, expected behavior and what happened, then share manually with your host. Exclude secrets, chat logs, workspace backups and private screenshots.",
          ),
        ],
      ],
    },
  ];
}
export function privacy(t) {
  return [
    [
      t("本地保存哪些内容", "What stays on the device"),
      t(
        "桌面应用在本机保存会话、项目、资料、成果、任务、用量和连接设置。选择记住 API 密钥后，应用使用系统凭据库。外部客户端和浏览器分别管理自己的登录。关闭窗口不会删除这些数据。",
        "The app keeps chats, projects, library content, artifacts, tasks, usage and connection settings locally. Remembered API keys use the system credential store. External clients and browsers manage their own sign-ins. Closing the window does not erase these records.",
      ),
    ],
    [
      t("何时会离开本机", "When data leaves the device"),
      t(
        "发送请求时，所选模型服务可能收到问题、会话上下文、所选附件、引用资料和项目内容。若另绑工具，搜索、计算、绘图等服务也会收到任务所需的数据。开始实时语音后会向语音服务发送麦克风音频。网络代理和第三方网关可能参与传输。",
        "Your chosen provider may receive prompts, context, attachments, references and project content when you send a request. Separately linked search, compute and image services receive task inputs. Live voice sends microphone audio to its service when started. Proxies and third-party gateways can be involved in transport.",
      ),
    ],
    [
      t("工具权限和费用", "Tool permissions and costs"),
      t(
        "请在「设置 → 工具与权限」保留请求批准。完全访问会跨项目与模型生效，命令可能读写项目之外的文件。网页任务可以把页面快照和导出内容发给模型。开启的定时任务可能在后台调用服务并消耗额度。实际收费与数据留存由各服务商决定。",
        "Keep approval prompts enabled under Settings → Tools & permissions. Full access applies across projects and models. Commands can read or modify files outside a project. Web tasks can send snapshots and exported contents to the model. Enabled schedules can use provider allowances in the background. Provider pricing and retention policies apply.",
      ),
    ],
    [
      t("更新和反馈", "Updates and diagnostics"),
      t(
        "自动检查默认关闭。检查更新会联系 GitHub 并提供应用版本和常规网络请求信息。诊断报告按需在本机生成，包含版本、系统类型、数据库检查及汇总计数，不自动上传。请自行检查你补充的反馈或截图。",
        "Automatic checks are off by default. Checking for updates contacts GitHub with app version and standard network information. On-demand diagnostics contain version, platform, a database check and aggregate counts. They are created locally with no automatic upload. Review any comments or screenshots you add.",
      ),
    ],
    [
      t("管理和删除", "Managing data"),
      t(
        "从应用移除连接后，还需要在服务商处独立管理授权。可在应用中管理会话、资料和成果。外部导出的副本、工作区备份和服务商保存的记录需要分别处理。.leysena 备份未加密。请勿将其作为诊断报告发送。",
        "After removing a connection, manage provider authorization separately. Manage chats, library files and artifacts in the app. Exported files, workspace backups and provider-side records must be handled separately. Backups are unencrypted. Never send a .leysena file as a diagnostic report.",
      ),
    ],
    [
      t("本网站和联系方式", "This site and support"),
      t(
        "这组页面可离线打开，没有统计脚本、登录表单或自动提交功能。使用中如有疑问或需要协助处理个人数据，请通过收到试用邀请时的渠道联系邀请人。",
        "These pages work offline. They have no analytics, sign-in forms or automatic submissions. If you have questions or need help with personal data, contact your host through the original invitation channel.",
      ),
    ],
  ];
}
