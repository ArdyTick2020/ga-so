/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置渲染：模型配置（configId 解耦）、动态 Prompt 模板、三分类日志管理与外观
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Checkbox, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Spin, Switch, Tag, message } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { useAutoRef } from '@/workbench/useAutoRef'
import { readTheme, setTheme } from '@/ability/core/theme'
import type { ThemeMode } from '@/ability/core/theme'
import { CUSTOM_MODEL_LIMITS, MODEL_SETTING_ITEM_ID, THINKING_LEVEL_OPTIONS } from './declare'
import type {
    CustomModelEntry,
    CustomModelFormValues,
    LogCategoryGroup,
    LogCategoryKey,
    LogPreviewData,
    PromptTemplateSnapshot,
    ThinkingLevel
} from './declare'
import {
    createCustomModel,
    deleteCustomModel,
    deleteLogFiles,
    downloadSingleLogFile,
    exportLogsZip,
    fetchLogCategories,
    fetchPromptTemplate,
    isModelConfigLoading,
    previewLogFile,
    readModelConfig,
    readModelConfigError,
    refreshModelConfig,
    resetPromptTemplate,
    savePromptTemplate,
    selectModel,
    selectThinkingLevel,
    updateCustomModel
} from './logic'
import './style.css'

/// 设置项行的公共属性
interface SettingRowProps {
    itemId: string
    label: string
    description: string
    control: ReactNode
}

function emptyForm(): CustomModelFormValues {
    return {
        id: '',
        name: '',
        baseUrl: '',
        apiKey: '',
        contextWindow: CUSTOM_MODEL_LIMITS.contextWindow.defaultValue,
        maxTokens: CUSTOM_MODEL_LIMITS.maxTokens.defaultValue,
        reasoning: false,
        vision: false
    }
}

function toForm(entry: CustomModelEntry): CustomModelFormValues {
    return {
        id: entry.id,
        name: entry.name ?? '',
        baseUrl: entry.baseUrl,
        apiKey: entry.apiKey ?? '',
        contextWindow: entry.contextWindow ?? CUSTOM_MODEL_LIMITS.contextWindow.defaultValue,
        maxTokens: entry.maxTokens ?? CUSTOM_MODEL_LIMITS.maxTokens.defaultValue,
        reasoning: !!entry.reasoning,
        vision: !!entry.vision
    }
}

function validateForm(form: CustomModelFormValues): string {
    const id = form.id.trim()
    if (!id) return '模型 ID 不能为空'
    if (!/^[A-Za-z0-9._:-]+$/.test(id)) return '模型 ID 只能包含字母、数字、点、下划线、冒号与短横线'
    if (!form.baseUrl.trim()) return 'Base URL 不能为空'
    return ''
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function SettingRow({ itemId, label, description, control }: SettingRowProps) {
    return (
        <div className="model-settings__row" data-setting-id={itemId} tabIndex={-1}>
            <div className="model-settings__text">
                <span className="model-settings__name">{label}</span>
                <span className="model-settings__desc">{description}</span>
            </div>
            <div className="model-settings__control">{control}</div>
        </div>
    )
}

/**
 * 模型配置内容页：读取 agent 状态，使用 configId 区分同名多配置自定义模型
 */
export function ModelSettingsTemplete() {
    const config = useAutoRef(() => readModelConfig())
    const loading = useAutoRef(() => isModelConfigLoading())
    const error = useAutoRef(() => readModelConfigError())

    const [formOpen, setFormOpen] = useState(false)
    const [editingConfigId, setEditingConfigId] = useState('')
    const [form, setForm] = useState<CustomModelFormValues>(emptyForm())
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        void refreshModelConfig()
    }, [])

    const models = config?.availableModels ?? []
    const customModels = config?.customModels ?? []

    const selectOptions = useMemo(() => {
        const nameCounts = new Map<string, number>()
        for (const m of models) {
            nameCounts.set(m.name, (nameCounts.get(m.name) ?? 0) + 1)
        }
        return models.map(model => {
            const host = model.baseUrl ? model.baseUrl.replace(/^https?:\/\//, '').split('/')[0] : ''
            const dup = (nameCounts.get(model.name) ?? 0) > 1
            const tags = [
                model.vision ? '识图' : '',
                model.custom ? '自定义' : '',
                dup && host ? host : ''
            ].filter(Boolean).join(' · ')
            return {
                value: model.configId || model.id,
                label: tags ? `${model.name} · ${tags}` : model.name
            }
        })
    }, [models])

    async function handleModelChange(selection: string): Promise<void> {
        try {
            await selectModel(selection)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '切换模型失败')
        }
    }

    async function handleLevelChange(level: ThinkingLevel): Promise<void> {
        try {
            await selectThinkingLevel(level)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '切换思考等级失败')
        }
    }

    function openCreate(): void {
        setEditingConfigId('')
        setForm(emptyForm())
        setFormOpen(true)
    }

    function openEdit(entry: CustomModelEntry): void {
        setEditingConfigId(entry.configId || entry.id)
        setForm(toForm(entry))
        setFormOpen(true)
    }

    async function handleSave(): Promise<void> {
        const invalid = validateForm(form)
        if (invalid) {
            message.error(invalid)
            return
        }

        const entry: CustomModelEntry = {
            id: form.id.trim(),
            name: form.name.trim() || undefined,
            baseUrl: form.baseUrl.trim(),
            ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
            contextWindow: form.contextWindow,
            maxTokens: form.maxTokens,
            reasoning: form.reasoning,
            vision: form.vision
        }

        setSaving(true)
        try {
            if (editingConfigId) await updateCustomModel(editingConfigId, entry)
            else await createCustomModel(entry)
            message.success('模型已保存')
            setFormOpen(false)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '保存模型失败')
        } finally {
            setSaving(false)
        }
    }

    async function handleDelete(configIdOrId: string): Promise<void> {
        try {
            await deleteCustomModel(configIdOrId)
            message.success('模型已删除')
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '删除模型失败')
        }
    }

    return (
        <div className="model-settings">
            <h3 className="model-settings__title">
                模型配置
                {config?.demo ? <Tag color="blue">演示模式</Tag> : null}
            </h3>

            {error ? (
                <div className="model-settings__error">
                    <span>{error}</span>
                    <Button type="link" size="small" onClick={() => void refreshModelConfig()}>重试</Button>
                </div>
            ) : null}

            {!config && loading ? (
                <div className="model-settings__loading"><Spin size="small" /></div>
            ) : null}

            <SettingRow
                itemId={MODEL_SETTING_ITEM_ID.model}
                label="默认模型"
                description="AI 助手与 agent 使用的模型；同名不同配置会按独立配置精准切换"
                control={(
                    <Select
                        className="model-settings__select"
                        value={config?.configId || config?.modelId || undefined}
                        loading={loading}
                        placeholder="选择模型"
                        onChange={value => void handleModelChange(value)}
                        options={selectOptions}
                    />
                )}
            />

            <SettingRow
                itemId={MODEL_SETTING_ITEM_ID.thinking}
                label="思考等级"
                description="推理模型的思考预算，等级越高耗时越久"
                control={(
                    <Select
                        className="model-settings__select model-settings__select--narrow"
                        value={config?.thinkingLevel ?? 'off'}
                        onChange={value => void handleLevelChange(value)}
                        options={THINKING_LEVEL_OPTIONS}
                    />
                )}
            />

            <div className="model-settings__row model-settings__row--column" data-setting-id={MODEL_SETTING_ITEM_ID.custom} tabIndex={-1}>
                <div className="model-settings__block-head">
                    <div className="model-settings__text">
                        <span className="model-settings__name">自定义模型</span>
                        <span className="model-settings__desc">兼容 OpenAI 接口的模型，支持同模型 ID 配置多组 Key / Base URL 共存</span>
                    </div>
                    <Button size="small" onClick={openCreate}>新增模型</Button>
                </div>

                <div className="model-settings__list">
                    {customModels.length === 0 ? (
                        <span className="model-settings__empty">还没有自定义模型</span>
                    ) : customModels.map(entry => {
                        const rowKey = entry.configId || entry.id
                        return (
                            <div className="model-settings__item" key={rowKey}>
                                <div className="model-settings__item-text">
                                    <span className="model-settings__item-name">
                                        {entry.name || entry.id}
                                        <Tag bordered={false}>自定义</Tag>
                                        {entry.vision ? <Tag color="green" bordered={false}>识图</Tag> : null}
                                    </span>
                                    <span className="model-settings__item-desc">{entry.id} · {entry.baseUrl}</span>
                                </div>
                                <div className="model-settings__item-actions">
                                    <Button size="small" onClick={() => openEdit(entry)}>编辑</Button>
                                    <Popconfirm
                                        title="删除这个模型？"
                                        okText="删除"
                                        cancelText="取消"
                                        onConfirm={() => void handleDelete(rowKey)}
                                    >
                                        <Button size="small" danger>删除</Button>
                                    </Popconfirm>
                                </div>
                            </div>
                        )
                    })}
                </div>
            </div>

            <Modal
                open={formOpen}
                title={editingConfigId ? '编辑自定义模型' : '新增自定义模型'}
                okText="保存"
                cancelText="取消"
                confirmLoading={saving}
                onOk={() => void handleSave()}
                onCancel={() => setFormOpen(false)}
            >
                <div className="model-settings__form">
                    <label className="model-settings__field">
                        <span className="model-settings__field-label">模型 ID</span>
                        <Input
                            value={form.id}
                            placeholder="例如 deepseek-chat"
                            onChange={event => setForm({ ...form, id: event.target.value })}
                        />
                    </label>

                    <label className="model-settings__field">
                        <span className="model-settings__field-label">显示名称</span>
                        <Input
                            value={form.name}
                            placeholder="选择模型时展示的名称"
                            onChange={event => setForm({ ...form, name: event.target.value })}
                        />
                    </label>

                    <label className="model-settings__field">
                        <span className="model-settings__field-label">Base URL</span>
                        <Input
                            value={form.baseUrl}
                            placeholder="https://api.deepseek.com"
                            onChange={event => setForm({ ...form, baseUrl: event.target.value })}
                        />
                    </label>

                    <label className="model-settings__field">
                        <span className="model-settings__field-label">API Key</span>
                        <Input.Password
                            value={form.apiKey}
                            placeholder="留空则沿用环境变量中的密钥"
                            onChange={event => setForm({ ...form, apiKey: event.target.value })}
                        />
                    </label>

                    <label className="model-settings__field">
                        <span className="model-settings__field-label">上下文窗口</span>
                        <InputNumber
                            min={CUSTOM_MODEL_LIMITS.contextWindow.min}
                            step={CUSTOM_MODEL_LIMITS.contextWindow.step}
                            addonAfter="tokens"
                            value={form.contextWindow}
                            onChange={value => {
                                if (value === null) return
                                setForm({ ...form, contextWindow: value })
                            }}
                        />
                    </label>

                    <label className="model-settings__field">
                        <span className="model-settings__field-label">最大输出</span>
                        <InputNumber
                            min={CUSTOM_MODEL_LIMITS.maxTokens.min}
                            step={CUSTOM_MODEL_LIMITS.maxTokens.step}
                            addonAfter="tokens"
                            value={form.maxTokens}
                            onChange={value => {
                                if (value === null) return
                                setForm({ ...form, maxTokens: value })
                            }}
                        />
                    </label>

                    <div className="model-settings__field model-settings__field--inline">
                        <span className="model-settings__field-label">推理模型</span>
                        <Switch
                            checked={form.reasoning}
                            onChange={checked => setForm({ ...form, reasoning: checked })}
                        />
                    </div>

                    <div className="model-settings__field model-settings__field--inline">
                        <span className="model-settings__field-label">支持图片理解 (Vision)</span>
                        <Switch
                            checked={form.vision}
                            onChange={checked => setForm({ ...form, vision: checked })}
                        />
                    </div>
                </div>
            </Modal>
        </div>
    )
}

/**
 * 动态 Prompt 模板设置页：仅在单轮发送瞬态组装，不污染对话历史；支持占位符一键插入与恢复默认
 */
export function PromptSettingsTemplete() {
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [snapshot, setSnapshot] = useState<PromptTemplateSnapshot | null>(null)
    const [draft, setDraft] = useState('')
    const areaRef = useRef<TextAreaRef>(null)

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const data = await fetchPromptTemplate()
            setSnapshot(data)
            setDraft(data.template)
            setError('')
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '读取 Prompt 模板失败')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        void load()
    }, [load])

    const insertPlaceholder = (token: string): void => {
        const rawEl = areaRef.current?.resizableTextArea?.textArea
        if (!rawEl) {
            setDraft(prev => (prev.endsWith('\n') || !prev ? `${prev}${token}` : `${prev}\n${token}`))
            return
        }
        const start = rawEl.selectionStart ?? draft.length
        const end = rawEl.selectionEnd ?? draft.length
        const next = `${draft.slice(0, start)}${token}${draft.slice(end)}`
        setDraft(next)
        window.requestAnimationFrame(() => {
            rawEl.focus()
            const pos = start + token.length
            rawEl.setSelectionRange(pos, pos)
        })
    }

    const handleSave = async (): Promise<void> => {
        if (!draft.trim()) {
            message.error('模板内容不能为空')
            return
        }
        setSaving(true)
        try {
            const saved = await savePromptTemplate(draft)
            setSnapshot(saved)
            setDraft(saved.template)
            message.success(saved.warnings.length ? '模板已保存（请注意警告提示）' : 'Prompt 模板已保存')
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '保存模板失败')
        } finally {
            setSaving(false)
        }
    }

    const handleReset = async (): Promise<void> => {
        setSaving(true)
        try {
            const reset = await resetPromptTemplate()
            setSnapshot(reset)
            setDraft(reset.template)
            message.success('已恢复默认 Prompt 模板')
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '恢复默认失败')
        } finally {
            setSaving(false)
        }
    }

    const dirty = snapshot !== null && draft !== snapshot.template
    const missingUserInput = !draft.includes('{{user_input}}')

    return (
        <div className="model-settings prompt-settings" data-setting-id={MODEL_SETTING_ITEM_ID.promptTemplate} tabIndex={-1}>
            <h3 className="model-settings__title">
                Prompt 模板
                {snapshot ? (
                    <Tag color={snapshot.isDefault ? 'default' : 'orange'} bordered={false}>
                        {snapshot.isDefault ? '默认模板' : '已自定义'}
                    </Tag>
                ) : null}
                {dirty ? <Tag color="blue" bordered={false}>未保存</Tag> : null}
            </h3>

            <p className="prompt-settings__desc">
                用于在单次模型请求前动态组装恢复进度、相关历史检索与当前外部附件；仅作用于当次模型上下文，不会改写或污染用户对话历史。
            </p>

            {error ? (
                <div className="model-settings__error">
                    <span>{error}</span>
                    <Button type="link" size="small" onClick={() => void load()}>重试</Button>
                </div>
            ) : null}

            {loading && !snapshot ? (
                <div className="model-settings__loading"><Spin size="small" /></div>
            ) : null}

            {snapshot ? (
                <>
                    <div className="prompt-settings__placeholders">
                        <span className="prompt-settings__sub">点击插入占位符：</span>
                        <div className="prompt-settings__chips">
                            {snapshot.placeholders.map(item => (
                                <button
                                    key={item.key}
                                    type="button"
                                    className="prompt-settings__chip"
                                    title={item.description}
                                    onClick={() => insertPlaceholder(item.token)}
                                >
                                    <code>{item.token}</code>
                                    {item.required ? <Tag color="red" bordered={false}>必需</Tag> : null}
                                </button>
                            ))}
                        </div>
                        <div className="prompt-settings__legend">
                            {snapshot.placeholders.map(item => (
                                <div key={item.key} className="prompt-settings__legend-row">
                                    <code>{item.token}</code>
                                    <span>{item.description}</span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {missingUserInput ? (
                        <div className="prompt-settings__warn">
                            建议保留 <code>{'{{user_input}}'}</code> 占位符，否则系统将自动把用户输入追加至模板末尾。
                        </div>
                    ) : null}

                    {snapshot.warnings.map((w, idx) => (
                        <div key={idx} className="prompt-settings__warn">{w}</div>
                    ))}

                    <Input.TextArea
                        ref={areaRef}
                        className="prompt-settings__editor"
                        rows={11}
                        value={draft}
                        onChange={event => setDraft(event.target.value)}
                        placeholder="编辑动态请求组装模板…"
                        spellCheck={false}
                    />

                    <div className="prompt-settings__actions">
                        <Popconfirm
                            title="恢复默认 Prompt 模板？"
                            description="当前自定义模板将被替换为系统默认配置。"
                            okText="确认恢复"
                            cancelText="取消"
                            onConfirm={() => void handleReset()}
                        >
                            <Button disabled={saving || (snapshot.isDefault && !dirty)}>恢复默认模板</Button>
                        </Popconfirm>
                        <Button type="primary" loading={saving} disabled={!dirty} onClick={() => void handleSave()}>
                            保存模板
                        </Button>
                    </div>
                </>
            ) : null}
        </div>
    )
}

/**
 * 系统日志管理页：三分类隔离（操作 / 服务运行 / AI 执行）、尾部预览、单文件下载、同分类多选打包 ZIP 与删除
 */
export function LogsSettingsTemplete() {
    const [loading, setLoading] = useState(true)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [groups, setGroups] = useState<LogCategoryGroup[]>([])
    const [activeCategory, setActiveCategory] = useState<LogCategoryKey>('operation')
    const [selectedNames, setSelectedNames] = useState<string[]>([])
    const [preview, setPreview] = useState<LogPreviewData | null>(null)
    const [previewLoading, setPreviewLoading] = useState(false)

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const list = await fetchLogCategories()
            setGroups(list)
            setError('')
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '加载日志列表失败')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        void load()
    }, [load])

    const currentGroup = useMemo(
        () => groups.find(g => g.key === activeCategory) ?? groups[0] ?? null,
        [groups, activeCategory]
    )
    const files = currentGroup?.files ?? []

    const switchCategory = (cat: LogCategoryKey): void => {
        setActiveCategory(cat)
        setSelectedNames([])
        setPreview(null)
    }

    const toggleName = (name: string, checked: boolean): void => {
        setSelectedNames(prev => (
            checked ? (prev.includes(name) ? prev : [...prev, name]) : prev.filter(item => item !== name)
        ))
    }

    const toggleSelectAll = (checked: boolean): void => {
        setSelectedNames(checked ? files.map(f => f.name) : [])
    }

    const handlePreview = async (name: string): Promise<void> => {
        setPreviewLoading(true)
        try {
            const data = await previewLogFile(activeCategory, name)
            setPreview(data)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '预览日志失败')
        } finally {
            setPreviewLoading(false)
        }
    }

    const handleDownloadSingle = async (name: string): Promise<void> => {
        try {
            await downloadSingleLogFile(activeCategory, name)
            message.success(`开始下载 ${name}`)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '下载日志失败')
        }
    }

    const handleExportZip = async (): Promise<void> => {
        if (!selectedNames.length) {
            message.info('请先勾选同一分类下的日志文件')
            return
        }
        setBusy(true)
        try {
            const filename = await exportLogsZip(activeCategory, selectedNames)
            message.success(`已打包导出 ${filename}`)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '打包导出 ZIP 失败')
        } finally {
            setBusy(false)
        }
    }

    const runDelete = async (names: string[]): Promise<void> => {
        setBusy(true)
        try {
            const res = await deleteLogFiles(activeCategory, names)
            message.success(`已删除 ${res.deleted.length} 个日志文件`)
            setSelectedNames(prev => prev.filter(n => !res.deleted.includes(n)))
            if (preview && res.deleted.includes(preview.name)) setPreview(null)
            await load()
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '删除日志失败')
        } finally {
            setBusy(false)
        }
    }

    const confirmBatchDelete = (): void => {
        if (!selectedNames.length) return
        Modal.confirm({
            title: `删除选中的 ${selectedNames.length} 个日志文件？`,
            content: '删除后将从磁盘永久移除，无法撤销。',
            okText: '确认删除',
            okButtonProps: { danger: true },
            cancelText: '取消',
            onOk: () => runDelete(selectedNames)
        })
    }

    const allSelected = files.length > 0 && selectedNames.length === files.length

    return (
        <div className="model-settings log-settings" data-setting-id={MODEL_SETTING_ITEM_ID.logs} tabIndex={-1}>
            <div className="log-settings__head">
                <h3 className="model-settings__title" style={{ margin: 0 }}>系统日志</h3>
                <Button size="small" loading={loading} onClick={() => void load()}>刷新</Button>
            </div>

            {error ? (
                <div className="model-settings__error">
                    <span>{error}</span>
                    <Button type="link" size="small" onClick={() => void load()}>重试</Button>
                </div>
            ) : null}

            <Segmented
                value={activeCategory}
                onChange={val => switchCategory(val as LogCategoryKey)}
                options={[
                    { value: 'operation', label: '操作日志' },
                    { value: 'runtime', label: '服务运行日志' },
                    { value: 'ai', label: 'AI 执行日志' }
                ]}
            />

            {currentGroup ? (
                <p className="log-settings__desc">{currentGroup.description}</p>
            ) : null}

            <div className="log-settings__toolbar">
                <Checkbox
                    checked={allSelected}
                    indeterminate={selectedNames.length > 0 && !allSelected}
                    disabled={!files.length}
                    onChange={event => toggleSelectAll(event.target.checked)}
                >
                    全选（{selectedNames.length}/{files.length}）
                </Checkbox>
                <div className="log-settings__batch-actions">
                    <Button
                        size="small"
                        type="primary"
                        disabled={!selectedNames.length || busy}
                        onClick={() => void handleExportZip()}
                    >
                        打包下载 ZIP
                    </Button>
                    <Button
                        size="small"
                        danger
                        disabled={!selectedNames.length || busy}
                        onClick={confirmBatchDelete}
                    >
                        批量删除
                    </Button>
                </div>
            </div>

            {loading && !groups.length ? (
                <div className="model-settings__loading"><Spin size="small" /></div>
            ) : files.length === 0 ? (
                <span className="model-settings__empty">该分类下暂无日志文件</span>
            ) : (
                <div className="log-settings__list">
                    {files.map(file => {
                        const checked = selectedNames.includes(file.name)
                        return (
                            <div
                                key={file.name}
                                className={['log-settings__item', preview?.name === file.name ? 'log-settings__item--active' : ''].filter(Boolean).join(' ')}
                            >
                                <Checkbox
                                    checked={checked}
                                    onChange={event => toggleName(file.name, event.target.checked)}
                                />
                                <div className="log-settings__item-info">
                                    <span className="log-settings__item-name">{file.name}</span>
                                    <span className="log-settings__item-meta">
                                        {formatBytes(file.size)} · {new Date(file.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                                    </span>
                                </div>
                                <div className="log-settings__item-actions">
                                    <Button size="small" loading={previewLoading && preview?.name === file.name} onClick={() => void handlePreview(file.name)}>
                                        预览
                                    </Button>
                                    <Button size="small" onClick={() => void handleDownloadSingle(file.name)}>
                                        下载
                                    </Button>
                                    <Popconfirm
                                        title={`删除日志 ${file.name}？`}
                                        okText="删除"
                                        cancelText="取消"
                                        onConfirm={() => void runDelete([file.name])}
                                    >
                                        <Button size="small" danger>删除</Button>
                                    </Popconfirm>
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}

            {preview ? (
                <div className="log-settings__preview">
                    <div className="log-settings__preview-head">
                        <span>
                            <strong>{preview.name}</strong>
                            <span className="log-settings__item-meta"> ({formatBytes(preview.totalSize)})</span>
                        </span>
                        <div className="log-settings__item-actions">
                            <Button size="small" onClick={() => void handleDownloadSingle(preview.name)}>下载完整日志</Button>
                            <Button size="small" onClick={() => setPreview(null)}>收起</Button>
                        </div>
                    </div>
                    <pre className="log-settings__preview-body">{preview.content || '（空日志）'}</pre>
                </div>
            ) : null}
        </div>
    )
}

/**
 * 外观内容页：切换浅色 / 深色主题，立即生效
 */
export function ThemeSettingsTemplete() {
    const mode = useAutoRef(() => readTheme())

    return (
        <div className="model-settings">
            <h3 className="model-settings__title">外观</h3>

            <SettingRow
                itemId={MODEL_SETTING_ITEM_ID.theme}
                label="主题"
                description="浅色与深色随时切换，会记住上次的选择"
                control={(
                    <Segmented
                        value={mode}
                        onChange={value => setTheme(value as ThemeMode)}
                        options={[
                            { value: 'light', label: '浅色' },
                            { value: 'dark', label: '深色' }
                        ]}
                    />
                )}
            />
        </div>
    )
}
