/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 公共设置-模型配置渲染：默认模型、思考等级与自定义模型管理
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Spin, Switch, Tag, message } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import { readTheme, setTheme } from '@/ability/core/theme'
import type { ThemeMode } from '@/ability/core/theme'
import { CUSTOM_MODEL_LIMITS, MODEL_SETTING_ITEM_ID, THINKING_LEVEL_OPTIONS } from './declare'
import type { CustomModelEntry, CustomModelFormValues, ThinkingLevel } from './declare'
import {
    createCustomModel,
    deleteCustomModel,
    isModelConfigLoading,
    readModelConfig,
    readModelConfigError,
    refreshModelConfig,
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

/// 空白表单：新增自定义模型时的初值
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

/**
 * 把已有条目回填到表单：编辑时复用同一套控件
 * @param entry 自定义模型
 * @returns 表单值
 */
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

/**
 * 校验表单：与 pi-agent 的规则保持一致
 * @param form 表单值
 * @returns 错误信息，通过时为空串
 */
function validateForm(form: CustomModelFormValues): string {
    const id = form.id.trim()
    if (!id) return '模型 ID 不能为空'
    if (!/^[A-Za-z0-9._:-]+$/.test(id)) return '模型 ID 只能包含字母、数字、点、下划线、冒号与短横线'
    if (!form.baseUrl.trim()) return 'Base URL 不能为空'
    return ''
}

/**
 * 设置项行：左侧名称与说明，右侧控件
 * @param props 行标题、说明、DOM 标识与控件
 * @returns 行节点
 */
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
 * 模型配置内容页：读取 agent 状态，切换即时生效，自定义模型直接增删改
 * @returns 设置内容节点
 */
export function ModelSettingsTemplete() {
    const config = useAutoRef(() => readModelConfig())
    const loading = useAutoRef(() => isModelConfigLoading())
    const error = useAutoRef(() => readModelConfigError())

    const [formOpen, setFormOpen] = useState(false)
    const [editingId, setEditingId] = useState('')
    const [form, setForm] = useState<CustomModelFormValues>(emptyForm())
    const [saving, setSaving] = useState(false)

    /// 进入设置页即拉取一次：离开后回到页面仍复用缓存
    useEffect(() => {
        void refreshModelConfig()
    }, [])

    const models = config?.availableModels ?? []
    const customModels = config?.customModels ?? []

    /**
     * 切换默认模型：失败时提示后端返回的原因
     * @param modelId 目标模型
     */
    async function handleModelChange(modelId: string): Promise<void> {
        try {
            await selectModel(modelId)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '切换模型失败')
        }
    }

    /**
     * 切换思考等级
     * @param level 目标等级
     */
    async function handleLevelChange(level: ThinkingLevel): Promise<void> {
        try {
            await selectThinkingLevel(level)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '切换思考等级失败')
        }
    }

    /**
     * 打开新增表单
     */
    function openCreate(): void {
        setEditingId('')
        setForm(emptyForm())
        setFormOpen(true)
    }

    /**
     * 打开编辑表单
     * @param entry 待编辑的自定义模型
     */
    function openEdit(entry: CustomModelEntry): void {
        setEditingId(entry.id)
        setForm(toForm(entry))
        setFormOpen(true)
    }

    /**
     * 保存表单：按是否有原 id 决定新增或更新
     */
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
            if (editingId) await updateCustomModel(editingId, entry)
            else await createCustomModel(entry)
            message.success('模型已保存')
            setFormOpen(false)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '保存模型失败')
        } finally {
            setSaving(false)
        }
    }

    /**
     * 删除自定义模型
     * @param id 模型 id
     */
    async function handleDelete(id: string): Promise<void> {
        try {
            await deleteCustomModel(id)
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
                description="AI 助手与 agent 使用的模型；切换后立即生效"
                control={(
                    <Select
                        className="model-settings__select"
                        value={config?.modelId || undefined}
                        loading={loading}
                        placeholder="选择模型"
                        onChange={value => void handleModelChange(value)}
                        options={models.map(model => ({
                            value: model.id,
                            label: `${model.name}${model.vision ? ' · 识图' : ''}${model.custom ? ' · 自定义' : ''}`
                        }))}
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
                        <span className="model-settings__desc">兼容 OpenAI 接口的模型，保存后出现在默认模型下拉里</span>
                    </div>
                    <Button size="small" onClick={openCreate}>新增模型</Button>
                </div>

                <div className="model-settings__list">
                    {customModels.length === 0 ? (
                        <span className="model-settings__empty">还没有自定义模型</span>
                    ) : customModels.map(entry => (
                        <div className="model-settings__item" key={entry.id}>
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
                                    onConfirm={() => void handleDelete(entry.id)}
                                >
                                    <Button size="small" danger>删除</Button>
                                </Popconfirm>
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            <Modal
                open={formOpen}
                title={editingId ? '编辑自定义模型' : '新增自定义模型'}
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
 * 外观内容页：切换浅色 / 深色主题，立即生效
 * @returns 设置内容节点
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
