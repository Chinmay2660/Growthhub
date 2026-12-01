"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Card, { CardHeader } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Chip from "@/components/ui/Chip";
import TablePagination from "@/components/ui/TablePagination";
import QuestionListView from "@/components/questions/QuestionListView";
import type { QuestionPointBurst } from "@/lib/question-points-burst";
import QuestionTableSearch from "@/components/questions/QuestionTableSearch";
import {
  compareQuestions,
  DEFAULT_QUESTION_TABLE_SORT,
  questionMatchesSearch,
  sliceTablePage,
  TABLE_PAGE_SIZE,
  toggleQuestionSort,
  type QuestionSortDir,
  type QuestionSortField,
} from "@/lib/utils";
import type { QuestionStatus, TodayQuestion } from "@/types";

function QuestionSection({
  title,
  subtitle,
  questions,
  emptyMessage,
  onStatusChange,
  pointBurst,
  searchInputId,
}: {
  title: string;
  subtitle: string;
  questions: TodayQuestion[];
  emptyMessage: string;
  onStatusChange: (id: string, status: QuestionStatus) => void;
  pointBurst?: QuestionPointBurst | null;
  searchInputId: string;
}) {
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<QuestionSortField>(DEFAULT_QUESTION_TABLE_SORT.sortBy);
  const [sortDir, setSortDir] = useState<QuestionSortDir>(DEFAULT_QUESTION_TABLE_SORT.sortDir);
  const [searchInput, setSearchInput] = useState("");

  const filtered = useMemo(() => {
    if (!searchInput.trim()) return questions;
    return questions.filter((q) => questionMatchesSearch(q, searchInput));
  }, [questions, searchInput]);

  const sorted = useMemo(
    () =>
      [...filtered].sort((a, b) =>
        compareQuestions(
          { ...a, trackLabel: a.trackLabel, subjectName: a.subjectName },
          { ...b, trackLabel: b.trackLabel, subjectName: b.subjectName },
          sortBy,
          sortDir
        )
      ),
    [filtered, sortBy, sortDir]
  );

  useEffect(() => {
    setPage(1);
  }, [searchInput]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / TABLE_PAGE_SIZE));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageItems = useMemo(
    () => sliceTablePage(sorted, page, TABLE_PAGE_SIZE),
    [sorted, page]
  );

  const handleSort = (field: QuestionSortField) => {
    const next = toggleQuestionSort(field, sortBy, sortDir);
    setSortBy(next.sortBy);
    setSortDir(next.sortDir);
    setPage(1);
  };

  if (questions.length === 0) {
    return (
      <div>
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">{title}</h3>
          <Chip variant="muted" className="!px-2 !py-0.5 !text-xs">0</Chip>
        </div>
        <p className="text-sm text-[var(--muted)]">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--foreground)]">{title}</h3>
          <Chip variant="muted" className="!px-2 !py-0.5 !text-xs">{questions.length}</Chip>
        </div>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{subtitle}</p>
      </div>
      <div className="space-y-3">
        <QuestionTableSearch
          value={searchInput}
          onChange={setSearchInput}
          inputId={searchInputId}
          className="max-w-md"
        />
        {filtered.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No questions match your search.</p>
        ) : (
          <>
            <QuestionListView
              questions={pageItems}
              onStatusChange={onStatusChange}
              pointBurst={pointBurst}
              sortBy={sortBy}
              sortDir={sortDir}
              onSort={handleSort}
            />
            <TablePagination page={page} total={sorted.length} onPageChange={setPage} />
          </>
        )}
      </div>
    </div>
  );
}

export default function TodayPlanCard({
  todayQuestions,
  onStatusChange,
  pointBurst = null,
}: {
  todayQuestions: { group: TodayQuestion[]; personal: TodayQuestion[] };
  onStatusChange: (id: string, status: QuestionStatus) => void;
  pointBurst?: QuestionPointBurst | null;
}) {
  const groupCount = todayQuestions.group.length;
  const personalCount = todayQuestions.personal.length;
  const total = groupCount + personalCount;
  const overdueCount = [...todayQuestions.group, ...todayQuestions.personal].filter((q) => q.overdueDays).length;

  return (
    <Card>
      <CardHeader
        title="Today's Questions"
        subtitle={
          total === 0
            ? "Nothing due today and nothing overdue"
            : `${groupCount} group · ${personalCount} personal${overdueCount ? ` · ${overdueCount} overdue` : ""}`
        }
        action={
          <Button href="/questions" variant="outline" size="sm">View All</Button>
        }
      />
      {total === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          You&apos;re all caught up. Set a practice date of today on a question in{" "}
          <Link href="/questions" className="-my-2.5 inline-block py-2.5 text-brand hover:underline">
            Questions
          </Link>{" "}
          and it will show up here, along with anything overdue.
        </p>
      ) : (
        <div className="space-y-6">
          {groupCount > 0 && (
            <QuestionSection
              title="Group"
              subtitle="Shared with everyone — each member tracks their own progress"
              questions={todayQuestions.group}
              emptyMessage="No group questions for today."
              onStatusChange={onStatusChange}
              pointBurst={pointBurst}
              searchInputId="today-group-questions-search"
            />
          )}
          {personalCount > 0 && (
            <QuestionSection
              title="Personal"
              subtitle="Only you — your private practice questions"
              questions={todayQuestions.personal}
              emptyMessage="No personal questions for today."
              onStatusChange={onStatusChange}
              pointBurst={pointBurst}
              searchInputId="today-personal-questions-search"
            />
          )}
        </div>
      )}
    </Card>
  );
}
