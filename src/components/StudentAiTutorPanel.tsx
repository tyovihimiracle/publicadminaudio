import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ExternalLink,
  Maximize2,
  Minimize2,
  RotateCcw,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  clearAiChatHistoryInFirestore,
  gatherAiTutorPromptContextFromFirestore,
  getAiTutorContextFromFirestore,
  saveAiChatTurnToFirestore,
} from '../lib/firestoreDb';
import type {
  AiChatMessageItem,
  AiTextbookCitation,
  AiWebSource,
  UserProfile,
} from '../types';

interface StudentAiTutorPanelProps {
  user: UserProfile;
  selectedLevel: string;
  selectedSemester?: 1 | 2;
  selectedSessionId?: number | null;
  selectedCourseId?: number | null;
  selectedCourseLabel?: string | null;
  compact?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onClose?: () => void;
}

function renderFormattedInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="fw-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded px-1 py-0.5 text-[12px] bg-[#F3ECE4] dark:bg-[#261912] font-mono-tabular"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderFormattedMessage(content: string): React.ReactNode {
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: Array<{ ordered: boolean; text: string }> = [];

  const flushList = (keyBase: number) => {
    if (listItems.length === 0) return;
    const isOrdered = listItems[0].ordered;
    const Tag = isOrdered ? 'ol' : 'ul';
    blocks.push(
      <Tag
        key={`list-${keyBase}`}
        className={`mb-2 ps-4 space-y-1 ${isOrdered ? 'list-decimal' : 'list-disc'}`}
      >
        {listItems.map((it, i) => (
          <li key={i} className="lh-base">
            {renderFormattedInline(it.text)}
          </li>
        ))}
      </Tag>
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(idx);
      return;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (listItems.length > 0 && listItems[0].ordered) flushList(idx);
      listItems.push({ ordered: false, text: bulletMatch[1] });
      return;
    }

    const numMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (numMatch) {
      if (listItems.length > 0 && !listItems[0].ordered) flushList(idx);
      listItems.push({ ordered: true, text: numMatch[1] });
      return;
    }

    flushList(idx);

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <p
          key={`h-${idx}`}
          className="fw-bold text-sm text-[#2B1810] dark:text-white mt-2 mb-1"
        >
          {renderFormattedInline(headingMatch[1])}
        </p>
      );
      return;
    }

    blocks.push(
      <p key={`p-${idx}`} className="mb-2 last:mb-0 lh-base">
        {renderFormattedInline(line)}
      </p>
    );
  });

  flushList(lines.length);
  return blocks;
}

export const StudentAiTutorPanel: React.FC<StudentAiTutorPanelProps> = ({
  user,
  selectedLevel,
  selectedSemester,
  selectedSessionId,
  selectedCourseId,
  selectedCourseLabel,
  compact = false,
  expanded = false,
  onToggleExpand,
  onClose,
}) => {
  const [messages, setMessages] = useState<AiChatMessageItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setError(null);
    try {
      const data = await getAiTutorContextFromFirestore(user);
      setMessages(data.messages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI Assistant.');
    } finally {
      setLoadingHistory(false);
    }
  }, [user]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  const sendQuestion = async (questionText: string) => {
    const clean = questionText.trim();
    if (!clean || sending) return;
    setError(null);
    setSending(true);

    const optimisticUser: AiChatMessageItem = {
      id: -Date.now(),
      role: 'user',
      content: clean,
      citations: [],
      webSources: [],
      refused: false,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setInput('');

    try {
      const ctx = await gatherAiTutorPromptContextFromFirestore(user, {
        scopeLevel: selectedLevel,
        scopeSemester: selectedSemester,
        scopeSessionId: selectedSessionId ?? undefined,
        scopeCourseId: selectedCourseId ?? undefined,
      });

      const aiRes = await apiFetch<{
        content: string;
        citations: AiTextbookCitation[];
        webSources: AiWebSource[];
        refused: boolean;
      }>('/api/student/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: clean,
          studentName: user.fullName,
          studentLevel: selectedLevel || user.academicLevel,
          scopeSemester: selectedSemester,
          history: ctx.history,
          coursesSummary: ctx.coursesSummary,
          lectureExcerpts: ctx.lectureExcerpts,
          textbookExcerpts: ctx.textbookExcerpts,
        }),
      });

      const saved = await saveAiChatTurnToFirestore(user, {
        userContent: clean,
        assistantContent: aiRes.content,
        scopeLevel: selectedLevel,
        scopeSemester: selectedSemester ?? null,
        citations: aiRes.citations,
        webSources: aiRes.webSources,
        refused: aiRes.refused,
      });

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUser.id),
        saved.userMessage,
        saved.assistantMessage,
      ]);
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUser.id));
      setInput(clean);
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to send your message right now.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  const handleClearChat = async () => {
    if (clearing || messages.length === 0) return;
    setClearing(true);
    setError(null);
    try {
      await clearAiChatHistoryInFirestore(user.uid);
      setMessages([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear conversation.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <section
      className={
        compact
          ? 'd-flex flex-column h-100 w-100 bg-[#FFFFFF] dark:bg-[#1C120D]'
          : 'space-y-3'
      }
    >
      {/* Clean AI Assistant Header */}
      <div
        className={
          compact
            ? 'px-3.5 py-2.5 border-bottom border-[#E6D9CC] dark:border-[#3D281D] d-flex align-items-center justify-content-between gap-2 shrink-0 bg-[#FFFFFF] dark:bg-[#1C120D]'
            : 'card bg-[#FFFFFF] dark:bg-[#1C120D] p-3.5 p-sm-4'
        }
      >
        <div className="d-flex align-items-center justify-content-between gap-2 w-100">
          <div className="d-flex align-items-center gap-2.5 min-w-0">
            <div
              className={`d-flex shrink-0 align-items-center justify-content-center rounded-3 bg-[#4A2C1D] dark:bg-[#7A4928] text-white ${
                compact ? 'h-9 w-9' : 'h-10 w-10'
              }`}
            >
              <Bot className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
            </div>
            <div className="min-w-0">
              <h2
                className={`${
                  compact ? 'text-sm' : 'h5'
                } fw-bold text-[#2B1810] dark:text-white truncate mb-0`}
              >
                AI Study Assistant
              </h2>
              <p className="text-[11px] text-[#6F4E37] dark:text-[#C9B29F] truncate mb-0">
                {selectedCourseLabel
                  ? `Focused on ${selectedCourseLabel}`
                  : 'Educational Q&A & live news'}
              </p>
            </div>
          </div>

          <div className="d-flex align-items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                disabled={clearing || sending}
                onClick={handleClearChat}
                className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1.5 text-xs border-[#E6D9CC] dark:border-[#3D281D] whitespace-nowrap min-h-[34px]"
                title="Start a fresh conversation"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className={compact ? 'd-none d-sm-inline' : ''}>
                  {clearing ? 'Clearing...' : 'New Chat'}
                </span>
              </button>
            )}

            {onToggleExpand && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="d-none d-md-inline-flex btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#2B1810] dark:hover:text-white"
                title={expanded ? 'Restore window size' : 'Expand window'}
                aria-label={expanded ? 'Restore window size' : 'Expand window'}
              >
                {expanded ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </button>
            )}

            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="btn btn-link p-1.5 text-[#6F4E37] dark:text-[#C9B29F] hover:text-[#2B1810] dark:hover:text-white"
                title="Minimize AI Assistant"
                aria-label="Minimize AI Assistant"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div
          className={`alert alert-danger d-flex align-items-center gap-2 py-2 px-3 text-xs mb-0 ${
            compact ? 'rounded-0 border-0 border-bottom' : 'rounded-3'
          }`}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Conversation Thread + Composer */}
      <div
        className={
          compact
            ? 'd-flex flex-column flex-grow-1 min-h-0 overflow-hidden'
            : 'card bg-[#FFFFFF] dark:bg-[#1C120D] overflow-hidden d-flex flex-column'
        }
      >
        <div
          className={`p-3 p-sm-4 space-y-3.5 overflow-y-auto ${
            compact ? 'flex-grow-1 min-h-0' : ''
          }`}
          style={compact ? undefined : { minHeight: '360px', maxHeight: '62dvh' }}
        >
          {loadingHistory ? (
            <div className="py-5 text-center text-xs text-[#6F4E37] dark:text-[#C9B29F]">
              Loading conversation...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-5 px-2 text-center space-y-2 my-auto">
              <div className="mx-auto d-flex h-11 w-11 align-items-center justify-content-center rounded-3 bg-[#F3ECE4] dark:bg-[#261912] text-[#5C3A21] dark:text-[#D4A373]">
                <Bot className="h-5 w-5" />
              </div>
              <p className="text-sm fw-bold text-[#2B1810] dark:text-white mb-0">
                Ask me anything educational
              </p>
              <p className="mx-auto max-w-sm text-xs text-[#6F4E37] dark:text-[#C9B29F] mb-0 lh-base">
                Ask questions about your courses, study concepts, exam preparation,
                or today&apos;s latest news.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`d-flex flex-column ${
                    isUser ? 'align-items-end' : 'align-items-start'
                  }`}
                >
                  <div
                    className={`rounded-3 px-3.5 py-2.5 text-sm ${
                      isUser
                        ? 'bg-[#5C3A21] dark:bg-[#7A4928] text-[#FFFFFF] max-w-[88%] sm:max-w-[78%]'
                        : msg.refused
                          ? 'bg-[#F3ECE4] dark:bg-[#2A1B14] border border-[#C68B59] dark:border-[#7A4928] text-[#2B1810] dark:text-[#F5ECE3] max-w-[94%] sm:max-w-[86%]'
                          : 'bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] text-[#2B1810] dark:text-[#F5ECE3] max-w-[94%] sm:max-w-[86%]'
                    }`}
                  >
                    {!isUser && msg.refused && (
                      <div className="d-flex align-items-center gap-1.5 text-[11px] fw-bold text-[#5C3A21] dark:text-[#D4A373] mb-1.5">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>Educational AI Policy</span>
                      </div>
                    )}

                    {isUser ? (
                      <p className="mb-0 whitespace-pre-wrap lh-base">{msg.content}</p>
                    ) : (
                      <div className="text-sm">{renderFormattedMessage(msg.content)}</div>
                    )}

                    {!isUser && msg.webSources.length > 0 && (
                      <div className="mt-2 pt-2 border-top border-[#E6D9CC] dark:border-[#3D281D] space-y-1 text-[11px]">
                        <p className="fw-semibold text-[#6F4E37] dark:text-[#C9B29F] mb-0">
                          News Sources:
                        </p>
                        <div className="d-flex flex-wrap gap-x-3 gap-y-1">
                          {msg.webSources.map((src) => (
                            <a
                              key={src.uri}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="d-inline-flex align-items-center gap-1 text-[#5C3A21] dark:text-[#D4A373] text-decoration-none hover:underline"
                            >
                              <span className="truncate max-w-[190px]">{src.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {sending && (
            <div className="d-flex align-items-start">
              <div className="rounded-3 bg-[#FAF7F3] dark:bg-[#261912] border border-[#E6D9CC] dark:border-[#3D281D] px-3.5 py-2.5 text-xs text-[#6F4E37] dark:text-[#C9B29F] d-flex align-items-center gap-2">
                <span className="spinner-border spinner-border-sm text-[#5C3A21] dark:text-[#D4A373]" />
                <span>Thinking...</span>
              </div>
            </div>
          )}
          <div ref={threadEndRef} />
        </div>

        {/* Message Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-top border-[#E6D9CC] dark:border-[#3D281D] p-2.5 p-sm-3 bg-[#FFFFFF] dark:bg-[#1C120D] shrink-0"
        >
          <div className="d-flex align-items-end gap-2">
            <textarea
              rows={compact ? 1 : 2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendQuestion(input);
                }
              }}
              placeholder="Ask a question or request today's news..."
              className="form-control form-control-sm flex-grow-1 resize-none min-h-[42px]"
              maxLength={4000}
              disabled={sending}
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="btn btn-success d-inline-flex align-items-center justify-content-center gap-1.5 px-3 py-2 min-h-[42px] text-xs fw-semibold shrink-0"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
              {!compact && <span className="d-none d-sm-inline">Send</span>}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
};
