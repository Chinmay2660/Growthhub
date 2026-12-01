"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, BellRing, CalendarPlus, MoreHorizontal } from "lucide-react";
import toast from "react-hot-toast";
import Button from "@/components/ui/Button";
import FloatingPanel from "@/components/ui/FloatingPanel";

const HOUR = 3_600_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const STORAGE_KEY = "mock-reminders-enabled";

/** Opens Google Calendar's "new event" screen prefilled with the mock time. */
function googleCalendarUrl(mockDate: string) {
  const start = new Date(mockDate);
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: "GrowthHub mock interview",
    dates: `${fmt(start)}/${fmt(new Date(start.getTime() + HOUR))}`,
    details: "Group mock interview round. Open GrowthHub to generate questions and score peers.",
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** "Add to calendar" redirect plus an in-browser reminder (works while GrowthHub is open in a tab). */
export default function MockScheduleActions({
  mockDate,
  extraItems,
}: {
  mockDate?: string | null;
  /** Extra menu entries (e.g. admin-only actions); receives a close callback and the shared item class. */
  extraItems?: (close: () => void, itemClass: string) => ReactNode;
}) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      setEnabled(
        localStorage.getItem(STORAGE_KEY) === "1" &&
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
      );
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!enabled || !mockDate) return;
    const start = new Date(mockDate).getTime();
    if (start < Date.now()) return;
    const delay = start - HOUR - Date.now();
    // Not yet inside the last hour: wait for it. Browser timers overflow past ~24.8 days (they would fire at
    // once), so a far-off mock waits until a later visit. Already inside the hour: no pop-up on every page view.
    if (delay <= 0 || delay > MAX_TIMER_MS) return;
    timer.current = setTimeout(() => {
      new Notification("Mock interview soon", {
        body: `Your group mock starts at ${new Date(start).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Kolkata",
        })} IST.`,
      });
    }, delay);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [enabled, mockDate]);

  const toggle = async () => {
    if (enabled) {
      setEnabled(false);
      try {
        localStorage.setItem(STORAGE_KEY, "0");
      } catch {
        /* storage unavailable */
      }
      toast("Reminder turned off");
      return;
    }
    if (typeof Notification === "undefined") {
      toast.error("This browser doesn't support notifications");
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      toast.error("Notifications are blocked for this site");
      return;
    }
    setEnabled(true);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* storage unavailable */
    }
    toast.success("You'll get a reminder 1 hour before, while this page is open");
  };

  if (!mockDate) return null;

  const itemClass =
    "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-[var(--foreground)] hover:bg-[var(--surface-muted)] md:min-h-9";

  return (
    <div ref={anchorRef} className="relative">
      <Button
        variant="outline"
        size="sm"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden /> More
      </Button>
      <FloatingPanel
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        role="menu"
        aria-label="More mock actions"
        align="end"
        width={232}
      >
        <a
          role="menuitem"
          className={itemClass}
          href={googleCalendarUrl(mockDate)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => setOpen(false)}
        >
          <CalendarPlus className="h-4 w-4" aria-hidden /> Add to calendar
        </a>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={enabled}
          className={itemClass}
          onClick={() => {
            setOpen(false);
            void toggle();
          }}
        >
          {enabled ? <BellRing className="h-4 w-4 text-brand" aria-hidden /> : <Bell className="h-4 w-4" aria-hidden />}
          {enabled ? "Reminder on" : "Remind me 1h before"}
        </button>
        {extraItems?.(() => setOpen(false), itemClass)}
      </FloatingPanel>
    </div>
  );
}
