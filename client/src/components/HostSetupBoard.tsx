import { ChangeEvent, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  GripVertical,
  Image as ImageIcon,
  LibraryBig,
  LayoutGrid,
  LogOut,
  Pencil,
  Play,
  Plus,
  Power,
  RadioTower,
  Share2,
  Sparkles,
  Ticket,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type JSZip from 'jszip';
import { useMeeting } from '../context/MeetingContext';
import { createNewPage } from '../meetingConfig';
import { getDefaultPageTitle as getDefaultPageTitleByKind } from '../pageCatalog';
import { LayoutTemplate, MeetingPageDefinition, PageSubmissionMode } from '../types';
import { PageEditor } from './PageEditor';
import { TemplateImportDialog, type TemplateImportMode } from './TemplateImportDialog';
import { TemplateLibraryDialog } from './TemplateLibraryDialog';
import {
  buildTemplateZip,
  mergeTemplateWithCurrent,
  readTemplateZip,
  resolveTemplateAssets,
  type TemplatePreview,
  type TemplateResolveProgress,
} from '../utils/templateIO';
import {
  deleteTemplate,
  downloadStoredTemplate,
  listTemplates,
  saveTemplate,
  type StoredTemplate,
} from '../utils/templateLibrary';

interface HostSetupBoardProps {
  defaultSelectedPageId?: string | null;
  roomTitle?: string;
  shareAddress?: string;
  copiedShareAddress?: boolean;
  shareAddressCopyFailed?: boolean;
  onCopyShareAddress?: () => void;
  ticketCode?: string;
  copiedTicket?: boolean;
  ticketCopyFailed?: boolean;
  onCopyTicket?: () => void;
  onLeaveRoom?: () => void;
  onEndRoom?: () => void;
}

export function HostSetupBoard({
  defaultSelectedPageId,
  roomTitle,
  shareAddress,
  copiedShareAddress = false,
  shareAddressCopyFailed = false,
  onCopyShareAddress,
  ticketCode,
  copiedTicket = false,
  ticketCopyFailed = false,
  onCopyTicket,
  onLeaveRoom,
  onEndRoom,
}: HostSetupBoardProps) {
  const {
    pages,
    pageContents,
    updatePages,
    importLayoutTemplate,
    startLive,
    isConnected,
    myTicket,
    error,
    clearError,
  } = useMeeting();
  const [draftPages, setDraftPages] = useState<MeetingPageDefinition[]>(pages);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [draggingPageId, setDraggingPageId] = useState<string | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const appliedDefaultSelectionRef = useRef<string | null>(null);
  const templateFileInputRef = useRef<HTMLInputElement | null>(null);

  const [showCreateShowcaseDialog, setShowCreateShowcaseDialog] = useState(false);
  const [pagePendingDelete, setPagePendingDelete] = useState<MeetingPageDefinition | null>(null);
  const [newShowcaseMode, setNewShowcaseMode] = useState<PageSubmissionMode>('url');
  const [newShowcaseRankingEnabled, setNewShowcaseRankingEnabled] = useState(true);
  const [newShowcaseTitle, setNewShowcaseTitle] = useState('');
  const [templateFeedback, setTemplateFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);
  const [pendingTemplateImport, setPendingTemplateImport] = useState<{
    zip: JSZip;
    template: LayoutTemplate;
    preview: TemplatePreview;
    fileName: string;
  } | null>(null);
  const [importProgress, setImportProgress] = useState<TemplateResolveProgress | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [exportName, setExportName] = useState('');
  const [exporting, setExporting] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [libraryTemplates, setLibraryTemplates] = useState<StoredTemplate[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);

  useEffect(() => {
    setDraftPages(pages);
  }, [pages]);

  useEffect(() => {
    if (
      defaultSelectedPageId &&
      defaultSelectedPageId !== appliedDefaultSelectionRef.current &&
      pages.some((page) => page.id === defaultSelectedPageId)
    ) {
      setSelectedPageId(defaultSelectedPageId);
      appliedDefaultSelectionRef.current = defaultSelectedPageId;
      return;
    }
    if (!selectedPageId || !pages.some((page) => page.id === selectedPageId)) {
      setSelectedPageId(pages[0]?.id ?? null);
    }
  }, [defaultSelectedPageId, pages, selectedPageId]);

  const editingIndex = editingPageId ? draftPages.findIndex((page) => page.id === editingPageId) : -1;
  const editingPage = editingIndex >= 0 ? draftPages[editingIndex] : null;

  async function commitPages(nextPages: MeetingPageDefinition[]) {
    setDraftPages(nextPages);
    setSaving(true);
    const success = await updatePages(nextPages);
    setSaving(false);
    if (!success) {
      setDraftPages(pages);
    }
  }

  function reorderPages(
    list: MeetingPageDefinition[],
    fromId: string,
    toId: string,
  ): MeetingPageDefinition[] {
    if (fromId === toId) {
      return list;
    }

    const fromIndex = list.findIndex((page) => page.id === fromId);
    const toIndex = list.findIndex((page) => page.id === toId);
    if (fromIndex < 0 || toIndex < 0) {
      return list;
    }

    const next = [...list];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
  }

  async function handleDrop(targetPageId: string) {
    const sourcePageId = draggingPageId;
    setDraggingPageId(null);
    if (!sourcePageId) {
      return;
    }
    const reordered = reorderPages(draftPages, sourcePageId, targetPageId);
    if (reordered === draftPages) {
      return;
    }
    await commitPages(reordered);
  }

  async function handleAddCanvasPage() {
    const sameKindCount = draftPages.filter((page) => page.kind === 'canvas').length;
    const newPage = createNewPage('canvas', sameKindCount + 1);
    await commitPages([...draftPages, newPage]);
    setSelectedPageId(newPage.id);
  }

  function openCreateShowcaseDialog() {
    setNewShowcaseMode('url');
    setNewShowcaseRankingEnabled(true);
    setNewShowcaseTitle('');
    setShowCreateShowcaseDialog(true);
  }

  async function handleCreateShowcasePage() {
    const sameKindCount = draftPages.filter((page) => page.kind === 'showcase').length;
    const newPage = createNewPage('showcase', sameKindCount + 1, {
      submissionMode: newShowcaseMode,
      rankingEnabled: newShowcaseRankingEnabled,
      title: newShowcaseTitle,
    });

    await commitPages([...draftPages, newPage]);
    setSelectedPageId(newPage.id);
    setShowCreateShowcaseDialog(false);
  }

  async function handleRemovePage(pageId: string) {
    const nextPages = draftPages.filter((page) => page.id !== pageId);
    setEditingPageId((current) => (current === pageId ? null : current));
    setSelectedPageId((current) => {
      if (current !== pageId) {
        return current;
      }
      return nextPages[0]?.id ?? null;
    });
    await commitPages(nextPages);
  }

  async function handleRenamePageTitle(targetPage: MeetingPageDefinition, rawTitle: string) {
    const trimmed = rawTitle.trim().slice(0, 64);
    const fallbackTitle = targetPage.title.trim() || getDefaultPageTitle(targetPage);
    const nextTitle = trimmed || fallbackTitle;
    if (nextTitle === targetPage.title) {
      return;
    }

    const nextPages = draftPages.map((pageItem) => {
      if (pageItem.id !== targetPage.id) {
        return pageItem;
      }
      return {
        ...pageItem,
        title: nextTitle,
      };
    });
    await commitPages(nextPages);
  }

  async function handleStartLive() {
    setStarting(true);
    await startLive();
    setStarting(false);
  }

  async function handleExportTemplate() {
    if (draftPages.length === 0) {
      setTemplateFeedback({ type: 'error', message: '当前编排为空，先添加页面后再导出。' });
      return;
    }
    const defaultName = buildDefaultTemplateName();
    setExportName(defaultName);
    setTemplateFeedback(null);
    setShowExportDialog(true);
  }

  function buildDefaultTemplateName(): string {
    const base = roomTitle?.trim() || '我的编排';
    const now = new Date();
    const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    return `${base} · ${stamp}`;
  }

  async function handleConfirmExport() {
    if (exporting) {
      return;
    }
    const name = exportName.trim() || buildDefaultTemplateName();
    setExporting(true);
    try {
      const validPageIds = new Set(draftPages.map((page) => page.id));
      const filteredContents = Array.from(pageContents.entries()).filter(([pageId]) =>
        validPageIds.has(pageId),
      );
      const { blob, assetCount } = await buildTemplateZip(name, draftPages, filteredContents);

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      link.href = objectUrl;
      link.download = `open-meetup-${name.replace(/[\\/:*?"<>|\s]+/g, '-')}-${timestamp}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);

      const savedTemplate = await saveTemplate({
        name,
        pageCount: draftPages.length,
        assetCount,
        zip: blob,
      });
      if (!savedTemplate) {
        setExporting(false);
        setShowExportDialog(false);
        setTemplateFeedback({
          type: 'error',
          message: `模板「${name}」的 ZIP 已下载，但模板库保存失败，请检查浏览器存储权限。`,
        });
        return;
      }

      setExporting(false);
      setShowExportDialog(false);
      setTemplateFeedback({
        type: 'success',
        message: `模板「${name}」已导出并保存到模板库（${draftPages.length} 页 / ${assetCount} 素材）。`,
      });
    } catch {
      setExporting(false);
      setTemplateFeedback({ type: 'error', message: '导出编排模板失败，请重试。' });
    }
  }

  function handleTriggerImportTemplate() {
    if (saving || importProgress !== null) {
      return;
    }
    templateFileInputRef.current?.click();
  }

  async function handleImportTemplateFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    try {
      const parsed = await readTemplateZip(file);
      setTemplateFeedback(null);
      setImportError(null);
      setPendingTemplateImport({
        zip: parsed.zip,
        template: parsed.template,
        preview: parsed.preview,
        fileName: parsed.fileName,
      });
    } catch (error) {
      setTemplateFeedback({
        type: 'error',
        message: error instanceof Error ? error.message : '无法读取模板文件，请确认为有效的 ZIP 格式。',
      });
    }
  }

  async function handleConfirmImportTemplate(mode: TemplateImportMode) {
    if (!pendingTemplateImport || importProgress !== null) {
      return;
    }

    setImportError(null);
    setImportProgress({ done: 0, total: 0 });
    try {
      const { zip, template } = pendingTemplateImport;
      const resolvedTemplate = await resolveTemplateAssets(zip, template, myTicket, (progress) =>
        setImportProgress(progress),
      );

      const payload =
        mode === 'merge'
          ? mergeTemplateWithCurrent(pages, Array.from(pageContents.entries()), resolvedTemplate)
          : resolvedTemplate;

      const success = await importLayoutTemplate(payload);
      if (!success) {
        setImportProgress(null);
        setImportError('提交失败：请确认当前处于编排阶段，且模板格式正确。');
        return;
      }

      setPendingTemplateImport(null);
      setImportProgress(null);
      setTemplateFeedback({
        type: 'success',
        message:
          mode === 'merge'
            ? `已合并 ${resolvedTemplate.pages.length} 个页面到当前编排。`
            : `已导入 ${resolvedTemplate.pages.length} 个页面并替换原编排。`,
      });
    } catch (error) {
      setImportProgress(null);
      setImportError(error instanceof Error ? error.message : '导入失败：上传模板资源时出错。');
    }
  }

  async function handleOpenLibrary() {
    setShowLibrary(true);
    setLibraryLoading(true);
    try {
      const templates = await listTemplates();
      setLibraryTemplates(templates);
    } catch {
      setLibraryTemplates([]);
      setTemplateFeedback({ type: 'error', message: '模板库读取失败，请检查浏览器存储权限。' });
    } finally {
      setLibraryLoading(false);
    }
  }

  async function handleApplyLibraryTemplate(template: StoredTemplate) {
    const file = new File([template.zip], `${template.name || 'template'}.zip`, { type: 'application/zip' });
    try {
      const parsed = await readTemplateZip(file);
      setShowLibrary(false);
      setTemplateFeedback(null);
      setImportError(null);
      setPendingTemplateImport({
        zip: parsed.zip,
        template: parsed.template,
        preview: parsed.preview,
        fileName: parsed.fileName,
      });
    } catch (error) {
      setShowLibrary(false);
      setTemplateFeedback({
        type: 'error',
        message: error instanceof Error ? error.message : '该模板文件无法读取。',
      });
    }
  }

  async function handleDeleteLibraryTemplate(template: StoredTemplate) {
    if (!window.confirm(`删除模板「${template.name}」？`)) {
      return;
    }
    try {
      await deleteTemplate(template.id);
      setLibraryTemplates(await listTemplates());
    } catch {
      setShowLibrary(false);
      setTemplateFeedback({ type: 'error', message: '模板删除或刷新失败，请检查浏览器存储权限后重试。' });
    }
  }

  const pageCountLabel = saving ? '同步中...' : `已编排 ${draftPages.length} 页`;
  const connectionLabel = isConnected ? '连接正常' : '连接中断';
  const displayTitle = roomTitle?.trim() || '未命名房间';

  return (
    <div className="page-enter h-full w-full overflow-hidden text-[var(--text)]">
      <div className="mx-auto flex h-full w-full max-w-[1480px] flex-col px-3 pb-4 pt-4 md:px-5">
        <div className="light-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-5">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--panel)] px-3 py-1 text-[11px] font-semibold tracking-[0.14em] text-[var(--primary)]">
              <Sparkles className="h-3.5 w-3.5" />
              SETUP
            </div>
            <h2 className="mt-1.5 text-lg font-semibold text-[var(--text)]">房间编排控制台</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="status-pill max-w-[260px]">
              <span className="truncate">房间：{displayTitle}</span>
            </span>
            <span className="status-pill">{pageCountLabel}</span>
            <span className={`status-pill ${isConnected ? 'status-pill--online' : 'status-pill--offline'}`}>
              <RadioTower className="h-3.5 w-3.5" />
              {connectionLabel}
            </span>
          </div>
        </div>

        <div className="mt-3 grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
          <section className="app-card min-h-0 overflow-hidden">
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3 md:px-5">
                <div>
                  <h3 className="text-base font-semibold text-[var(--text)]">页面流程</h3>
                  <p className="mt-1 text-xs text-[var(--text-soft)]">
                    核心编排区域：点击卡片编辑，拖拽调整播放顺序。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleOpenLibrary()}
                    disabled={saving || importProgress !== null}
                    className="btn-base btn-compact btn-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <LibraryBig className="h-3.5 w-3.5" />
                    模板库
                  </button>
                  <button
                    type="button"
                    onClick={handleTriggerImportTemplate}
                    disabled={saving || importProgress !== null}
                    className="btn-base btn-compact btn-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入模板
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportTemplate()}
                    disabled={saving || importProgress !== null}
                    className="btn-base btn-compact btn-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出模板
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAddCanvasPage()}
                    disabled={saving}
                    className="btn-base btn-compact btn-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增自由画布
                  </button>
                  <button
                    type="button"
                    onClick={openCreateShowcaseDialog}
                    disabled={saving}
                    className="btn-base btn-compact btn-secondary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增互动页
                  </button>
                </div>
              </div>

              {error ? (
                <div className="mx-4 mt-3 flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 md:mx-5">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={clearError}
                    className="shrink-0 text-xs font-semibold text-amber-700 underline-offset-2 hover:underline"
                  >
                    知道了
                  </button>
                </div>
              ) : null}

              {templateFeedback ? (
                <div
                  className={`mx-4 mt-3 rounded-xl border px-3 py-2 text-sm md:mx-5 ${
                    templateFeedback.type === 'error'
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {templateFeedback.message}
                </div>
              ) : null}

              <div className="min-h-0 flex-1 overflow-auto p-3 md:p-4">
                {draftPages.length === 0 ? (
                  <div className="flex h-full min-h-[240px] items-center justify-center rounded-2xl border border-dashed border-[var(--border)] bg-[var(--panel-soft)] px-6 text-center">
                    <div className="max-w-md">
                      <p className="text-sm font-semibold text-[var(--text)]">编排台为空</p>
                      <p className="mt-2 text-sm text-[var(--text-soft)]">
                        当前没有页面。先新增自由画布或互动页，再开始你的房间流程编排。
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 pr-1 sm:grid-cols-2 2xl:grid-cols-3">
                    {draftPages.map((page, index) => {
                      const selected = selectedPageId === page.id;
                      const pageMeta = getPageMeta(page);
                      const isDragging = draggingPageId === page.id;
                      const isShowcase = page.kind === 'showcase';
                      const modeLabel = page.submissionMode === 'image' ? '图片' : 'URL';
                      const rankingLabel = page.rankingEnabled === false ? '关闭排名' : '开启排名';
                      return (
                        <div
                          key={page.id}
                          draggable
                          onDragStart={() => setDraggingPageId(page.id)}
                          onDragEnd={() => setDraggingPageId(null)}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={() => void handleDrop(page.id)}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedPageId(page.id);
                            if (page.kind === 'canvas') {
                              setEditingPageId(page.id);
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' && event.key !== ' ') {
                              return;
                            }
                            event.preventDefault();
                            setSelectedPageId(page.id);
                            if (page.kind === 'canvas') {
                              setEditingPageId(page.id);
                            }
                          }}
                          className={`group relative w-full cursor-pointer rounded-2xl border p-4 text-left transition ${
                            selected
                              ? `${pageMeta.selectedClass} shadow-[0_14px_28px_oklch(0.45_0.03_206_/_0.18)]`
                              : `${pageMeta.cardClass} hover:-translate-y-0.5 hover:shadow-[0_12px_24px_oklch(0.42_0.02_206_/_0.16)]`
                          } ${isDragging ? 'opacity-45' : ''}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--panel-light)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-soft)]">
                                  第 {index + 1} 页
                                </span>
                                <div
                                  className={`inline-flex items-center gap-2 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${pageMeta.badgeClass}`}
                                >
                                  {pageMeta.icon}
                                  {pageMeta.label}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1">
                              <GripVertical className="h-4 w-4 shrink-0 text-[var(--text-soft)]" />
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setPagePendingDelete(page);
                                }}
                                aria-label={`删除页面：${page.title || getDefaultPageTitle(page)}`}
                                disabled={saving}
                                className="btn-base btn-compact h-7 w-7 rounded-md border border-[var(--border)] bg-[var(--panel-light)] p-0 text-[var(--text-soft)] hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <label className="mt-3 block">
                            <span className="mb-1 block text-[11px] font-semibold tracking-[0.08em] text-[var(--text-soft)]">
                              {isShowcase ? '互动页标题' : '自由画布标题'}
                            </span>
                            <input
                              type="text"
                              key={`${page.id}:${page.title}`}
                              defaultValue={page.title || ''}
                              autoComplete="off"
                              autoCorrect="off"
                              spellCheck={false}
                              placeholder={getDefaultPageTitle(page)}
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => event.stopPropagation()}
                              onBlur={(event) => void handleRenamePageTitle(page, event.target.value)}
                              className="app-input app-input-light h-9 px-3 text-sm"
                            />
                          </label>
                          <p className="mt-2 text-sm leading-6 text-[var(--text-soft)]">
                            {pageMeta.description}
                          </p>

                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            {isShowcase ? (
                              <>
                                <span className="rounded-full border border-[var(--border)] bg-[var(--panel-light)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-soft)]">
                                  上传类型：{modeLabel}
                                </span>
                                <span className="rounded-full border border-[var(--border)] bg-[var(--panel-light)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-soft)]">
                                  {rankingLabel}
                                </span>
                              </>
                            ) : (
                              <span className="rounded-full border border-[var(--border)] bg-[var(--panel-light)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-soft)]">
                                支持网页/图片/HTML/Markdown
                              </span>
                            )}
                          </div>

                          <div
                            className={`mt-4 inline-flex items-center gap-1 text-xs font-medium ${pageMeta.hintClass}`}
                          >
                            <LayoutGrid className="h-3.5 w-3.5" />
                            {page.kind === 'canvas' ? '点击进入编辑' : '播放态自动渲染（可折叠操作端）'}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>

          <aside className="flex min-h-0 flex-col gap-3">
            {shareAddress ? (
              <div className="app-card p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="section-title">参与者访问地址</p>
                  <Share2 className="h-4 w-4 text-[var(--accent)]" />
                </div>
                <p className="mono mt-1 break-all text-sm font-semibold text-[var(--text)]">{shareAddress}</p>
                {isLoopbackShareAddress(shareAddress) ? (
                  <p
                    role="alert"
                    className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs leading-5 text-amber-800"
                  >
                    这是 Loopback 本机地址，手机无法通过 localhost、127.0.0.1 或 ::1
                    访问。请改用主持人的局域网 IP 地址。
                  </p>
                ) : (
                  <p className="mt-1 text-xs leading-5 text-[var(--text-soft)]">
                    将这个地址发给同一局域网内的参与者即可进入房间。
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => onCopyShareAddress?.()}
                  disabled={!onCopyShareAddress}
                  className="btn-base btn-secondary mt-2.5 h-9 w-full rounded-lg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {copiedShareAddress ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  {copiedShareAddress ? '已复制地址' : '复制访问地址'}
                </button>
                {shareAddressCopyFailed ? (
                  <ManualCopyField label="手动复制访问地址" value={shareAddress} />
                ) : null}
              </div>
            ) : null}

            {ticketCode ? (
              <div className="app-card p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="section-title">Host Ticket</p>
                  <Ticket className="h-4 w-4 text-[var(--accent)]" />
                </div>
                <p className="mono mt-1 truncate text-sm font-semibold text-[var(--text)]">{ticketCode}</p>
                <p className="mt-1 text-xs leading-5 text-[var(--text-soft)]">
                  更换浏览器或使用隐私模式时用于恢复主持人身份。
                </p>
                <button
                  type="button"
                  onClick={() => onCopyTicket?.()}
                  disabled={!onCopyTicket}
                  className="btn-base btn-secondary mt-2.5 h-9 w-full rounded-lg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {copiedTicket ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  {copiedTicket ? '已复制 Ticket' : '复制 Ticket'}
                </button>
                {ticketCopyFailed ? <ManualCopyField label="手动复制 Ticket" value={ticketCode} /> : null}
              </div>
            ) : null}

            <div className="app-card p-3.5">
              <p className="section-title">播放控制</p>
              <button
                type="button"
                onClick={handleStartLive}
                disabled={starting || saving || !isConnected || draftPages.length === 0}
                className="btn-base btn-primary mt-2 h-11 w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                {starting ? '进入播放中...' : '开始播放'}
              </button>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onLeaveRoom?.()}
                  disabled={!onLeaveRoom}
                  className="btn-base btn-secondary h-10 rounded-lg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <LogOut className="h-4 w-4" />
                  退出房间
                </button>
                <button
                  type="button"
                  onClick={() => onEndRoom?.()}
                  disabled={!onEndRoom}
                  className="btn-base btn-danger-soft h-10 rounded-lg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Power className="h-4 w-4" />
                  结束房间
                </button>
              </div>

              <p className="mt-2 text-xs text-[var(--text-soft)]">
                进入播放后会锁定页面结构，仅保留翻页与互动控制。
              </p>
            </div>
          </aside>
        </div>
      </div>

      <input
        ref={templateFileInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(event) => {
          void handleImportTemplateFile(event);
        }}
      />

      {editingPage && editingIndex >= 0 && (
        <PageEditor
          pageId={editingPage.id}
          pageIndex={editingIndex}
          onClose={() => {
            setEditingPageId(null);
          }}
        />
      )}

      {pendingTemplateImport ? (
        <TemplateImportDialog
          fileName={pendingTemplateImport.fileName}
          preview={pendingTemplateImport.preview}
          currentPageCount={pages.length}
          progress={importProgress}
          error={importError}
          onConfirm={(mode) => void handleConfirmImportTemplate(mode)}
          onCancel={() => {
            if (importProgress !== null) {
              return;
            }
            setPendingTemplateImport(null);
            setImportError(null);
          }}
        />
      ) : null}

      {showExportDialog ? (
        <SetupDialog
          labelledby="export-template-title"
          onDismiss={() => {
            if (!exporting) setShowExportDialog(false);
          }}
          className="w-full max-w-md overflow-hidden"
        >
          <div className="border-b border-[var(--border)] px-5 py-4">
            <p className="text-xs font-semibold tracking-[0.08em] text-[var(--accent)]">导出模板</p>
            <h3 id="export-template-title" className="mt-1 text-lg font-semibold text-[var(--text)]">
              为这份编排起个名字
            </h3>
            <p className="mt-2 text-sm text-[var(--text-soft)]">
              将导出 {draftPages.length} 页（含画布与上传素材），并自动保存到本机模板库。
            </p>
          </div>
          <div className="px-5 py-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-[var(--text)]">模板名称</span>
              <input
                type="text"
                autoFocus
                value={exportName}
                onChange={(event) => setExportName(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                className="app-input app-input-light"
                placeholder="例如：敏捷回顾 · 标准流程"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3">
            <button
              type="button"
              onClick={() => setShowExportDialog(false)}
              disabled={exporting}
              className="btn-base btn-secondary h-9 rounded-md px-3 text-sm"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmExport()}
              className="btn-base btn-primary h-9 rounded-md px-4 text-sm disabled:cursor-not-allowed disabled:opacity-50"
              disabled={exporting}
            >
              {exporting ? '导出中...' : '导出 ZIP'}
            </button>
          </div>
        </SetupDialog>
      ) : null}

      {showLibrary ? (
        <TemplateLibraryDialog
          templates={libraryTemplates}
          loading={libraryLoading}
          onApply={(template) => void handleApplyLibraryTemplate(template)}
          onDownload={downloadStoredTemplate}
          onDelete={(template) => void handleDeleteLibraryTemplate(template)}
          onClose={() => setShowLibrary(false)}
        />
      ) : null}

      {pagePendingDelete ? (
        <SetupDialog
          labelledby="delete-page-title"
          onDismiss={() => {
            if (!saving) setPagePendingDelete(null);
          }}
          className="w-full max-w-md overflow-hidden"
        >
          <div className="px-5 py-4">
            <h3 id="delete-page-title" className="text-lg font-semibold text-[var(--text)]">
              删除「{pagePendingDelete.title || getDefaultPageTitle(pagePendingDelete)}」？
            </h3>
            <p className="mt-2 text-sm leading-6 text-[var(--text-soft)]">
              该页内容与作品提交将一并删除。请先导出需要保留的成果；保存失败时会恢复原页面。
            </p>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => setPagePendingDelete(null)}
              className="btn-base btn-secondary h-9 rounded-md px-3 text-sm"
            >
              保留页面
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                const pageId = pagePendingDelete.id;
                void handleRemovePage(pageId).then(() => setPagePendingDelete(null));
              }}
              className="btn-base btn-danger-soft h-9 rounded-md px-3 text-sm"
            >
              {saving ? '正在删除…' : '确认删除'}
            </button>
          </div>
        </SetupDialog>
      ) : null}

      {showCreateShowcaseDialog ? (
        <SetupDialog
          labelledby="create-showcase-title"
          onDismiss={() => setShowCreateShowcaseDialog(false)}
          className="w-full max-w-lg overflow-hidden"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
            <div>
              <p className="text-xs font-semibold tracking-[0.08em] text-[var(--accent)]">互动页配置</p>
              <h3 id="create-showcase-title" className="mt-1 text-lg font-semibold text-[var(--text)]">
                设置上传类型与排名规则
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateShowcaseDialog(false)}
              className="btn-base btn-secondary h-9 w-9 rounded-md p-0"
              aria-label="关闭"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="px-5 py-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-[var(--text)]">
                互动页标题（可自定义）
              </span>
              <input
                type="text"
                autoFocus
                value={newShowcaseTitle}
                onChange={(event) => setNewShowcaseTitle(event.target.value)}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="默认：互动页 N"
                className="app-input app-input-light"
              />
            </label>

            <p className="mt-4 text-sm font-medium text-[var(--text)]">上传内容类型</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setNewShowcaseMode('url')}
                className={`btn-base h-10 rounded-md text-sm ${newShowcaseMode === 'url' ? 'btn-primary' : 'btn-secondary'}`}
              >
                URL 链接
              </button>
              <button
                type="button"
                onClick={() => setNewShowcaseMode('image')}
                className={`btn-base h-10 rounded-md text-sm ${newShowcaseMode === 'image' ? 'btn-primary' : 'btn-secondary'}`}
              >
                图片上传
              </button>
            </div>

            <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
              <input
                type="checkbox"
                checked={newShowcaseRankingEnabled}
                onChange={(event) => setNewShowcaseRankingEnabled(event.target.checked)}
              />
              开启排名（前三名显示金银铜皇冠）
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3">
            <button
              type="button"
              onClick={() => setShowCreateShowcaseDialog(false)}
              className="btn-base btn-secondary h-9 rounded-md px-3 text-sm"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleCreateShowcasePage()}
              disabled={saving}
              className="btn-base btn-primary h-9 rounded-md px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              确认新增
            </button>
          </div>
        </SetupDialog>
      ) : null}
    </div>
  );
}

function SetupDialog({
  labelledby,
  onDismiss,
  className,
  children,
}: {
  labelledby: string;
  onDismiss: () => void;
  className: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previouslyFocusedRef = useRef<Element | null>(
    typeof document !== 'undefined' ? document.activeElement : null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = previouslyFocusedRef.current;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  function dismiss() {
    dialogRef.current?.close();
    onDismiss();
  }

  return (
    <dialog
      ref={dialogRef}
      className={`dialog-panel ${className}`}
      aria-labelledby={labelledby}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      {children}
    </dialog>
  );
}

function ManualCopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2">
      <p role="alert" className="text-xs leading-5 text-amber-800">
        浏览器未允许自动复制。下方内容已全选，请按 Ctrl/Cmd+C，或长按后选择“复制”。
      </p>
      <input
        autoFocus
        readOnly
        aria-label={label}
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        onClick={(event) => event.currentTarget.select()}
        className="app-input app-input-light mt-2 h-9 w-full font-mono text-xs"
      />
    </div>
  );
}

export function isLoopbackShareAddress(address: string): boolean {
  try {
    const hostname = new URL(address).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '::1' ||
      hostname.startsWith('127.')
    );
  } catch {
    return false;
  }
}

function getPageMeta(page: MeetingPageDefinition): {
  label: string;
  description: string;
  icon: JSX.Element;
  cardClass: string;
  selectedClass: string;
  badgeClass: string;
  hintClass: string;
} {
  if (page.kind === 'showcase') {
    const modeLabel = page.submissionMode === 'image' ? '图片' : 'URL';
    const rankingLabel = page.rankingEnabled === false ? '不启用排名' : '启用排名';
    return {
      label: '互动页',
      description: `参与者提交 ${modeLabel} 内容统一展示，当前${rankingLabel}。`,
      icon: <ImageIcon className="h-3.5 w-3.5" />,
      cardClass: 'kind-card kind-card--showcase',
      selectedClass: 'kind-card kind-card--showcase-active',
      badgeClass: 'kind-badge kind-badge--showcase',
      hintClass: 'kind-hint--showcase',
    };
  }

  return {
    label: '自由画布',
    description: '用于放置网页、图片、HTML 或 Markdown 内容块。',
    icon: <Pencil className="h-3.5 w-3.5" />,
    cardClass: 'kind-card kind-card--canvas',
    selectedClass: 'kind-card kind-card--canvas-active',
    badgeClass: 'kind-badge kind-badge--canvas',
    hintClass: 'kind-hint--canvas',
  };
}

function getDefaultPageTitle(page: MeetingPageDefinition): string {
  return getDefaultPageTitleByKind(page.kind);
}
