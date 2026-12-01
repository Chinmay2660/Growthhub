"use client";

import { useRevalidate } from "@/lib/use-revalidate";
import { useCallback, useEffect, useRef, useState } from "react";
import { Input, Textarea } from "@/components/ui/Input";
import Link from "next/link";
import clsx from "clsx";
import ExpandableQuestionContent from "@/components/questions/ExpandableQuestionContent";
import MockDateModal from "@/components/groups/MockDateModal";
import MockScheduleActions from "@/components/groups/MockScheduleActions";
import RubricTrendChart from "@/components/groups/RubricTrendChart";
import { apiGet, apiPatch, apiPost, getErrorMessage } from "@/lib/api";
import Card, { CardHeader } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Modal from "@/components/ui/Modal";
import ModalFooter from "@/components/ui/ModalFooter";
import FormField from "@/components/ui/FormField";
import Chip from "@/components/ui/Chip";
import ProgressBar, { ProgressRing } from "@/components/ui/ProgressBar";
import { MockInterviewsSkeleton, ErrorState } from "@/components/ui/StateViews";
import { formatDate, formatDateTime, parseAppDateTime, toDateTimeLocalValue } from "@/lib/utils";
import toast from "react-hot-toast";
import { canManageGroup, isGroupAdminRole } from "@/lib/group-roles";
import { useConfirm } from "@/components/providers/ConfirmProvider";
import type { GroupRole, MockInterviewSchedule, MockInterviewScheduleMember } from "@/types";

const STATUS_LABEL: Record<MockInterviewScheduleMember["status"], string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
};

const STATUS_VARIANT: Record<
  MockInterviewScheduleMember["status"],
  "muted" | "warning" | "success"
> = {
  not_started: "muted",
  in_progress: "warning",
  completed: "success",
};

function roundTabLabel(round: MockInterviewSchedule["rounds"][number]) {
  if (round.interviewDate) return formatDate(round.interviewDate);
  if (round.isCurrent) return "Upcoming";
  return "No date";
}

type ViewMode = "schedule" | "history";

const LIVE_TTL_MS = 20_000;

function memberInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function ViewModeTabs({
  mode,
  onChange,
  historyCount,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  historyCount: number;
}) {
  const tabs: { id: ViewMode; label: string }[] = [
    { id: "schedule", label: "Upcoming" },
    { id: "history", label: historyCount > 0 ? `Past (${historyCount})` : "Past" },
  ];

  return (
    <div className="flex rounded-lg bg-[var(--surface-muted)] p-0.5">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={clsx(
            "min-h-10 rounded-md px-3 py-1.5 text-xs font-semibold transition-all sm:min-h-0 sm:text-sm",
            mode === tab.id
              ? "bg-[var(--card)] text-[var(--foreground)] shadow-soft"
              : "text-[var(--muted)] hover:text-[var(--foreground)]"
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export default function GroupMockInterviewsTab({
  groupId,
  currentUserId,
}: {
  groupId: string;
  currentUserId?: string;
}) {
  const [schedule, setSchedule] = useState<MockInterviewSchedule | null>(null);
  const [activeRoundId, setActiveRoundId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [generating, setGenerating] = useState(false);
  const [showLogModal, setShowLogModal] = useState(false);
  const [mockScoreText, setMockScoreText] = useState("70");
  const mockScoreValue = mockScoreText.trim() === "" ? NaN : Number(mockScoreText);
  const mockScoreValid = Number.isInteger(mockScoreValue) && mockScoreValue >= 0 && mockScoreValue <= 100;
  const [mockWeaknesses, setMockWeaknesses] = useState("");
  const [mockFeedback, setMockFeedback] = useState("");
  const [rubric, setRubric] = useState({ communication: 3, correctness: 3, depth: 3, confidence: 3 });
  const [submittingScore, setSubmittingScore] = useState(false);
  const [mockDate, setMockDate] = useState("");
  const [savingMockDate, setSavingMockDate] = useState(false);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("schedule");

  // Rounds already fetched, keyed by round id. A past round never changes, so switching back to it is instant
  // and costs no request; the live round is re-fetched only once its copy is older than LIVE_TTL_MS.
  const cacheRef = useRef(new Map<string, { data: MockInterviewSchedule; at: number }>());
  // The round the screen currently wants; a response for any other round (slow, out of order) is dropped.
  const wantedRef = useRef("");

  const load = useCallback(async (roundId?: string, silent = false) => {
    if (!silent && roundId) wantedRef.current = roundId;
    if (!silent) setLoading(true);
    try {
      const query = roundId ? `&roundId=${roundId}` : "";
      const data = await apiGet<MockInterviewSchedule>(
        `/api/mock-interviews/schedule?groupId=${groupId}${query}`,
        {
          onCached: (c) => {
            if (wantedRef.current && c.activeRoundId !== wantedRef.current) return;
            setSchedule(c);
            setLoading(false);
          },
        }
      );
      cacheRef.current.set(data.activeRoundId, { data, at: Date.now() });
      const wanted = wantedRef.current;
      // Apply only the round we are waiting for. If the server fell back to another round because the
      // requested one no longer exists, adopt that one instead of waiting forever.
      const wantedExists = !wanted || data.rounds.some((r) => r._id === wanted);
      if (wantedExists && wanted && data.activeRoundId !== wanted) return;
      wantedRef.current = data.activeRoundId;
      setSchedule(data);
      setActiveRoundId((prev) => (prev === data.activeRoundId ? prev : data.activeRoundId));
      setError("");
    } catch (err) {
      if (!silent) {
        setError(getErrorMessage(err, "Failed to load mock interviews"));
        setSchedule(null);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [groupId]);

  // Any write makes every cached round suspect.
  const invalidateRounds = () => cacheRef.current.clear();

  const patchRoundAndMemberDates = (scheduledAt: string) => {
    setSchedule((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rounds: prev.rounds.map((r) =>
          r._id === prev.activeRoundId ? { ...r, interviewDate: scheduledAt } : r
        ),
        members: prev.members.map((m) => ({ ...m, scheduledAt })),
      };
    });
  };

  useEffect(() => {
    wantedRef.current = activeRoundId;
    const hit = activeRoundId ? cacheRef.current.get(activeRoundId) : undefined;
    if (!hit) {
      void load(activeRoundId || undefined);
      return;
    }
    setSchedule(hit.data);
    setLoading(false);
    const frozen = hit.data.isViewingHistory;
    if (!frozen && Date.now() - hit.at > LIVE_TTL_MS) void load(activeRoundId, true);
  }, [load, activeRoundId]);

  // Polling / focus refreshes only matter for the live round; past rounds are frozen.
  useRevalidate(() => {
    if (schedule?.isViewingHistory) return;
    void load(activeRoundId || undefined, true);
  });

  const selected = schedule?.members.find((m) => m.userId === selectedId) ?? null;
  const activeRound = schedule?.rounds.find((r) => r._id === schedule.activeRoundId);
  const isHistory = viewMode === "history" || (schedule?.isViewingHistory ?? false);
  // A completed round moves to Past even while it is still the latest one.
  const pastRounds = schedule?.rounds.filter((r) => !r.isCurrent || r.isCompleted) ?? [];
  const upcomingEmpty = viewMode === "schedule" && (schedule?.currentRoundCompleted ?? false);

  const switchViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    if (!schedule) return;
    if (mode === "schedule" && schedule.currentRoundId) {
      setActiveRoundId(schedule.currentRoundId);
    } else if (mode === "history" && pastRounds.length > 0) {
      setActiveRoundId(pastRounds[pastRounds.length - 1]._id);
    }
  };

  const myRole = schedule?.members.find((m) => m.userId === currentUserId)?.role as GroupRole | undefined;
  const canManage = canManageGroup(myRole);
  const isGroupAdmin = isGroupAdminRole(myRole);
  const confirm = useConfirm();
  const [completing, setCompleting] = useState(false);
  const isSelf = selectedId === currentUserId;
  const canGenerate =
    canManage &&
    schedule?.canGenerate &&
    !isHistory &&
    selected &&
    !selected.session &&
    !isSelf &&
    currentUserId;
  const canScore =
    !isHistory &&
    selected?.session &&
    currentUserId &&
    !isSelf &&
    !selected.session.currentUserHasScored;

  const generateQuestions = async () => {
    if (!currentUserId || !selectedId || !schedule) return;
    setGenerating(true);
    try {
      const data = await apiPost<{
        intervieweeName: string;
        questions: unknown[];
      }>("/api/mock-interviews/generate", {
        intervieweeId: selectedId,
        groupId,
        roundId: schedule.activeRoundId,
      });
      toast.success(
        `Picked ${data.questions.length} done questions for ${data.intervieweeName}`
      );
      invalidateRounds();
      await load(schedule.activeRoundId);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to generate questions"));
    } finally {
      setGenerating(false);
    }
  };

  const [nextRoundMode, setNextRoundMode] = useState(false);
  // "Now" is read once when the page opens: render must stay pure, and a stale minute is harmless here.
  const [openedAt] = useState(() => Date.now());
  const roundHasPassed = activeRound?.interviewDate ? new Date(activeRound.interviewDate).getTime() < openedAt : false;

  const openNextRoundModal = () => {
    setMockDate("");
    setNextRoundMode(true);
    setShowScheduleModal(true);
  };

  const openScheduleModal = () => {
    setNextRoundMode(false);
    setMockDate(
      activeRound?.interviewDate ? toDateTimeLocalValue(activeRound.interviewDate) : ""
    );
    setShowScheduleModal(true);
  };

  const saveMockDate = async (opts?: { instant?: boolean }) => {
    const instant = opts?.instant === true;
    if (!schedule || (!mockDate && !instant)) return;
    setSavingMockDate(true);
    try {
      if (nextRoundMode) {
        const created = await apiPatch<{ roundId: string; roundNumber: number }>("/api/mock-interviews/schedule", {
          action: "startNextRound",
          groupId,
          ...(instant ? { instant: true } : { scheduledAt: parseAppDateTime(mockDate).toISOString() }),
        });
        toast.success(instant ? `Round ${created.roundNumber} started` : `Round ${created.roundNumber} scheduled`);
        setViewMode("schedule");
        setShowScheduleModal(false);
        setNextRoundMode(false);
        invalidateRounds();
        await load(created.roundId);
        return;
      }
      const data = await apiPatch<{ scheduledAt: string }>("/api/mock-interviews/schedule", {
        action: "setMockDate",
        groupId,
        roundId: schedule.activeRoundId,
        ...(instant ? { instant: true } : { scheduledAt: parseAppDateTime(mockDate).toISOString() }),
      });
      invalidateRounds();
      patchRoundAndMemberDates(data.scheduledAt);
      toast.success(instant ? "Mock started" : "Group mock date saved");
      setShowScheduleModal(false);
      void load(schedule.activeRoundId, true);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to save mock date"));
    } finally {
      setSavingMockDate(false);
    }
  };

  const markRoundComplete = async () => {
    if (!schedule) return;
    const ok = await confirm({
      title: "Mark round complete?",
      message: "This moves the round to Past. You can then schedule the next one.",
      confirmLabel: "Mark complete",
      variant: "default",
    });
    if (!ok) return;
    setCompleting(true);
    try {
      await apiPatch("/api/mock-interviews/schedule", {
        action: "completeRound",
        groupId,
        roundId: schedule.activeRoundId,
      });
      toast.success("Round moved to Past");
      invalidateRounds();
      await load(schedule.activeRoundId);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to complete round"));
    } finally {
      setCompleting(false);
    }
  };

  const submitMockScore = async () => {
    if (!currentUserId || !selected?.session || !mockScoreValid) return;
    setSubmittingScore(true);
    try {
      await apiPost("/api/mock-interviews", {
        sessionId: selected.session._id,
        intervieweeId: selectedId,
        groupId,
        score: mockScoreValue,
        weaknesses: mockWeaknesses.split(",").map((s) => s.trim()).filter(Boolean),
        strengths: [],
        feedback: mockFeedback.trim() || undefined,
        rubric,
      });
      toast.success("Your score has been submitted");
      setShowLogModal(false);
      setMockWeaknesses("");
      setMockFeedback("");
      setRubric({ communication: 3, correctness: 3, depth: 3, confidence: 3 });
      setMockScoreText("70");
      invalidateRounds();
      await load(schedule?.activeRoundId);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to submit score"));
    } finally {
      setSubmittingScore(false);
    }
  };

  if (loading && !schedule) return <MockInterviewsSkeleton />;
  if (error && !schedule) return <ErrorState message={error} onRetry={() => load()} />;
  if (!schedule) return <ErrorState message="Schedule not found" onRetry={() => load()} />;

  const memberTotal = schedule.members.length;
  const completedCount = schedule.members.filter((m) => m.status === "completed").length;
  const inProgressCount = schedule.members.filter((m) => m.status === "in_progress").length;
  const completionPct =
    memberTotal > 0 ? Math.round((completedCount / memberTotal) * 100) : 0;
  const currentRoundHasDate = Boolean(activeRound?.interviewDate);
  const isMockToday = schedule.canGenerate;
  const roundDateLabel = activeRound?.interviewDate
    ? formatDateTime(activeRound.interviewDate)
    : "Not scheduled";

  const showRoster = !upcomingEmpty && (viewMode === "schedule" || pastRounds.length > 0);

  return (
    <div className="space-y-6">
      <MockScheduleActions mockDate={activeRound?.interviewDate} />
      <Card>
        <CardHeader
          title="Mock interviews"
          subtitle={
            viewMode === "history"
              ? "Past rounds, questions, and peer scores"
              : "One group mock date — generate questions and score peers"
          }
          action={
            <ViewModeTabs
              mode={viewMode}
              onChange={switchViewMode}
              historyCount={pastRounds.length}
            />
          }
        />

        {upcomingEmpty ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)]/40 px-4 py-10 text-center">
            <p className="text-sm font-medium text-[var(--foreground)]">No upcoming mock</p>
            <p className="mt-1 text-sm text-[var(--muted)]">
              The last round is complete and moved to Past.
              {canManage ? " Start one now or schedule it for later." : " An admin can schedule the next one."}
            </p>
            {canManage && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button size="sm" onClick={() => void saveMockDate({ instant: true })} loading={savingMockDate}>
                  Start instant mock
                </Button>
                <Button size="sm" variant="outline" onClick={openNextRoundModal}>
                  Schedule for later
                </Button>
              </div>
            )}
          </div>
        ) : viewMode === "history" && pastRounds.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)]/40 px-4 py-8 text-center">
            <p className="text-sm font-medium text-[var(--foreground)]">No past mocks yet</p>
            <p className="mt-1 text-sm text-[var(--muted)]">
              Older rounds show up here when your group has run mocks before.
            </p>
          </div>
        ) : (
          <>
            <div
              className="mb-5 rounded-xl border border-[var(--border)] p-4 sm:p-5"
              style={{
                background:
                  "linear-gradient(135deg, color-mix(in srgb, var(--accent) 8%, var(--card)) 0%, var(--card) 55%)",
              }}
            >
              <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <ProgressRing value={completionPct} size={88} />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                      {viewMode === "history" ? "Past round" : "Upcoming round"}
                    </p>
                    <p className="mt-0.5 text-lg font-bold text-[var(--foreground)] sm:text-xl">
                      {roundDateLabel}
                    </p>
                    <p className="mt-1 text-sm text-[var(--muted)]">
                      {completedCount} of {memberTotal} completed
                      {inProgressCount > 0 ? ` · ${inProgressCount} in progress` : ""}
                    </p>
                    <div className="mt-3 max-w-xs">
                      <ProgressBar value={completionPct} size="sm" />
                    </div>
                  </div>
                </div>

                {viewMode === "schedule" && canManage && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={openScheduleModal}>
                      {currentRoundHasDate ? "Edit group mock date" : "Set group mock date"}
                    </Button>
                    {isMockToday || roundHasPassed ? (
                      <Button size="sm" onClick={openNextRoundModal}>
                        Start next round
                      </Button>
                    ) : null}
                    {isGroupAdmin && currentRoundHasDate ? (
                      <Button size="sm" variant="outline" onClick={() => void markRoundComplete()} loading={completing}>
                        Mark complete
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>

              {viewMode === "history" && pastRounds.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
                  {pastRounds.map((round) => (
                    <Chip
                      key={round._id}
                      variant="brand"
                      active={schedule.activeRoundId === round._id}
                      onClick={() => setActiveRoundId(round._id)}
                      className="!px-3 !py-1.5 !text-sm"
                    >
                      {roundTabLabel(round)}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {showRoster && (
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
            <div className="min-w-0 overflow-hidden rounded-xl border border-[var(--border)]">
              <div className="border-b border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Team roster
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[28rem] text-sm">
                  <caption className="sr-only">Team roster mock interview progress</caption>
                  <thead>
                    <tr className="text-left text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                      <th scope="col" className="px-3 py-2.5">Member</th>
                      <th scope="col" className="px-3 py-2.5">Done</th>
                      <th scope="col" className="px-3 py-2.5">Status</th>
                      <th scope="col" className="hidden px-3 py-2.5 md:table-cell">Mock Qs</th>
                      <th scope="col" className="hidden px-3 py-2.5 sm:table-cell">Scores</th>
                      <th scope="col" className="px-3 py-2.5 text-right">Avg</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.members.map((member) => {
                      const isSelected = selectedId === member.userId;
                      return (
                        <tr
                          key={member.userId}
                          className={clsx(
                            "cursor-pointer border-t border-[var(--border)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50",
                            isSelected
                              ? "bg-brand/10"
                              : "hover:bg-[var(--surface-muted)]/60"
                          )}
                          aria-selected={isSelected}
                          tabIndex={0}
                          onClick={() => setSelectedId(member.userId)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedId(member.userId);
                            }
                          }}
                        >
                          <td
                            className={clsx(
                              "px-3 py-3",
                              // accent bar on the open member's row, so it's clear whose details are shown
                              isSelected && "shadow-[inset_3px_0_0_0_var(--accent)]"
                            )}
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand/15 text-xs font-bold text-brand"
                                aria-hidden
                              >
                                {memberInitials(member.name)}
                              </span>
                              <Link
                                href={`/users/${member.userId}`}
                                className="inline-flex min-h-10 min-w-0 items-center font-medium text-brand hover:underline md:min-h-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="line-clamp-1">
                                  {member.name}
                                  {member.userId === currentUserId ? " (you)" : ""}
                                </span>
                              </Link>
                            </div>
                          </td>
                          <td className="px-3 py-3 font-medium tabular-nums">
                            {member.questionsDone}
                          </td>
                          <td className="px-3 py-3">
                            <Chip variant={STATUS_VARIANT[member.status]} className="!text-xs">
                              {STATUS_LABEL[member.status]}
                            </Chip>
                          </td>
                          <td className="hidden px-3 py-3 text-[var(--muted)] md:table-cell">
                            {member.questionCount > 0 ? member.questionCount : "—"}
                          </td>
                          <td className="hidden px-3 py-3 text-[var(--muted)] sm:table-cell">
                            {member.session
                              ? `${member.scoresSubmitted}/${member.scoresExpected}`
                              : "—"}
                          </td>
                          <td className="px-3 py-3 text-right font-semibold tabular-nums text-brand">
                            {member.averageScore !== null ? member.averageScore : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
              {selected ? (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/30 p-4">
                  <div className="flex items-start gap-3">
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand/15 text-sm font-bold text-brand"
                      aria-hidden
                    >
                      {memberInitials(selected.name)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-[var(--foreground)]">
                          {selected.name}
                          {selected.userId === currentUserId ? " (you)" : ""}
                        </p>
                        <Chip variant="brand" className="!text-xs">
                          Viewing
                        </Chip>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--muted)]">
                        {selected.session
                          ? `Generated ${formatDate(selected.session.createdAt)}`
                          : activeRound?.interviewDate
                            ? `Group mock · ${formatDateTime(activeRound.interviewDate)}`
                            : "No group mock date set"}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 space-y-4">
                    <div className="rounded-lg bg-[var(--card)] px-3 py-2.5 text-sm text-[var(--muted)]">
                      <span className="font-semibold text-[var(--foreground)]">
                        {selected.questionsDone}
                      </span>{" "}
                      done questions
                      {!isHistory && " · pool for mock picks"}
                    </div>

                    {canGenerate ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full"
                        onClick={generateQuestions}
                        loading={generating}
                      >
                        {generating ? "Picking…" : "Generate from done questions"}
                      </Button>
                    ) : null}

                    {!isHistory &&
                      !isMockToday &&
                      activeRound?.interviewDate &&
                      !selected.session &&
                      !isSelf && (
                        <p className="text-xs text-[var(--muted)]">
                          Generation opens on {formatDate(activeRound.interviewDate)}.
                        </p>
                      )}

                    {isSelf && !selected.session && !isHistory && (
                      <p className="text-xs text-[var(--muted)]">
                        A teammate generates your mock from your done list.
                      </p>
                    )}

                    {selected.session ? (
                      <>
                        <div className="space-y-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                            Mock questions
                          </p>
                          {selected.session.questions.map((q) => (
                            <div
                              key={`${q.subjectId}-${q.questionId ?? q.question}`}
                              className="inset-panel p-3"
                            >
                              <p className="text-xs font-semibold uppercase text-brand">
                                {q.subjectName}
                              </p>
                              <ExpandableQuestionContent content={q.question} className="mt-1 space-y-2" />
                            </div>
                          ))}
                        </div>

                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                            Peer scores
                          </p>
                          <div className="mt-2 space-y-1.5">
                            {selected.session.expectedScorers.map((scorerId) => {
                              const scorer = schedule.members.find((m) => m.userId === scorerId);
                              const submitted = selected.session!.scores.find(
                                (s) => s.interviewerId === scorerId
                              );
                              return (
                                <div
                                  key={scorerId}
                                  className="flex items-center justify-between rounded-lg bg-[var(--card)] px-3 py-2 text-sm"
                                >
                                  <span className="min-w-0">
                                    <span className="block truncate">{scorer?.name ?? "Member"}</span>
                                    {submitted?.rubric && (
                                      <span className="block text-xs text-[var(--muted)]">
                                        Comm {submitted.rubric.communication} · Correct{" "}
                                        {submitted.rubric.correctness} · Depth {submitted.rubric.depth} ·
                                        Conf {submitted.rubric.confidence}
                                      </span>
                                    )}
                                    {submitted?.weaknesses && submitted.weaknesses.length > 0 && (
                                      <span className="block text-xs text-[var(--muted)]">
                                        Work on: {submitted.weaknesses.join(", ")}
                                      </span>
                                    )}
                                    {submitted?.feedback && (
                                      <span className="block text-xs text-[var(--muted)]">
                                        “{submitted.feedback}”
                                      </span>
                                    )}
                                  </span>
                                  {submitted ? (
                                    <span className="font-semibold text-emerald-600">
                                      {submitted.score}
                                    </span>
                                  ) : (
                                    <span className="text-[var(--muted)]">Pending</span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {canScore ? (
                          <Button size="sm" className="w-full" onClick={() => setShowLogModal(true)}>
                            Submit my score
                          </Button>
                        ) : null}
                        {selected.session.currentUserHasScored ? (
                          <p className="text-center text-xs text-emerald-600">
                            You submitted your score.
                          </p>
                        ) : null}
                      </>
                    ) : isHistory ? (
                      <p className="text-sm text-[var(--muted)]">
                        {selected.status === "not_started"
                          ? "No mock on this date."
                          : "No session data for this member."}
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-10 text-center">
                  <p className="text-sm font-medium text-[var(--foreground)]">Select a member</p>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    {viewMode === "history"
                      ? "View questions and scores for that round."
                      : "Generate questions or submit scores."}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </Card>

      <RubricTrendChart
        groupId={groupId}
        userId={selected?.userId ?? currentUserId ?? undefined}
        name={selected && selected.userId !== currentUserId ? selected.name : undefined}
      />

      <MockDateModal
        open={showScheduleModal}
        onClose={() => setShowScheduleModal(false)}
        value={mockDate}
        onChange={setMockDate}
        onSave={(opts) => void saveMockDate(opts)}
        saving={savingMockDate}
        title={nextRoundMode ? "Schedule next round" : "Schedule group mock"}
      />

      <Modal
        open={showLogModal}
        onClose={() => setShowLogModal(false)}
        title="Submit Mock Score"
        size="sm"
      >
        <div className="space-y-3">
          <p className="text-xs text-[var(--muted)]">
            Score {selected?.name}&apos;s mock. One score per member.
          </p>
          <FormField label="Score (0-100)">
            <Input
              type="number"
              min={0}
              max={100}
              value={mockScoreText}
              onChange={(e) => setMockScoreText(e.target.value)}
              aria-invalid={!mockScoreValid}
              className="max-w-[8rem] !py-1.5 !text-sm"
            />
          </FormField>
          <div className="space-y-2">
            <p className="text-xs font-medium">Rubric (1 = poor, 5 = excellent)</p>
            {(["communication", "correctness", "depth", "confidence"] as const).map((key) => (
              <div key={key} className="flex items-center justify-between gap-3">
                <span className="text-xs capitalize">{key}</span>
                <div
                  className="flex gap-1"
                  role="radiogroup"
                  aria-label={`${key[0].toUpperCase()}${key.slice(1)} (1 poor, 5 excellent)`}
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={rubric[key] === n}
                      tabIndex={rubric[key] === n || (!rubric[key] && n === 1) ? 0 : -1}
                      onKeyDown={(e) => {
                        const delta =
                          e.key === "ArrowRight" || e.key === "ArrowDown"
                            ? 1
                            : e.key === "ArrowLeft" || e.key === "ArrowUp"
                              ? -1
                              : 0;
                        if (!delta) return;
                        e.preventDefault();
                        const next = Math.min(5, Math.max(1, n + delta));
                        setRubric((r) => ({ ...r, [key]: next }));
                        const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
                        radios?.[next - 1]?.focus();
                      }}
                      onClick={() => setRubric((r) => ({ ...r, [key]: n }))}
                      className={clsx(
                        "h-7 w-7 rounded-md border text-xs font-semibold transition-colors",
                        rubric[key] === n
                          ? "border-brand bg-brand text-white"
                          : "border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--chip-bg-hover)]"
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <FormField label="Feedback notes">
            <Textarea
              value={mockFeedback}
              onChange={(e) => setMockFeedback(e.target.value)}
              rows={3}
              placeholder="What went well, what to improve…"
              className="!py-1.5 !text-sm"
            />
          </FormField>
          <FormField label="Weak areas (comma separated)">
            <Input
              type="text"
              value={mockWeaknesses}
              onChange={(e) => setMockWeaknesses(e.target.value)}
              placeholder="Multithreading, SQL joins"
              className="!py-1.5 !text-sm"
            />
          </FormField>
          <ModalFooter className="!mt-4" onCancel={() => setShowLogModal(false)} cancelDisabled={submittingScore}>
            <Button onClick={submitMockScore} loading={submittingScore} disabled={!mockScoreValid}>
              {submittingScore ? "Submitting…" : "Submit score"}
            </Button>
          </ModalFooter>
        </div>
      </Modal>
    </div>
  );
}
