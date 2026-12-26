"use client";
import React from "react";

export type SortState = { key: string; dir: "asc" | "desc" };

/** A table heading that sorts by its column. Click again to flip the order.
 *  Figures start biggest first, text starts A to Z. */
export default function SortTh({ label, k, sort, onSort, right, center, className = "" }: {
  label: string; k: string; sort: SortState; onSort: (s: SortState) => void; right?: boolean; center?: boolean; className?: string;
}) {
  const on = sort.key === k;
  return (
    <th className={`${right ? "text-right" : center ? "text-center" : "text-left"} ${className}`} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort({ key: k, dir: on ? (sort.dir === "desc" ? "asc" : "desc") : (right ? "desc" : "asc") })}
        className={`inline-flex items-center gap-1 uppercase cursor-pointer hover:text-foreground ${on ? "text-foreground font-bold" : ""}`}>
        {label}<span className="text-[9px]">{on ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

/** Rows in the order the headings ask for. Rows that tie keep their own order. */
export function sortRows<T>(rows: T[], sort: SortState, value: (row: T, key: string) => string | number): T[] {
  const m = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a, sort.key), y = value(b, sort.key);
    if (typeof x === "string" && typeof y === "string") return x.localeCompare(y, "en", { sensitivity: "base", numeric: true }) * m;
    return (x < y ? -1 : x > y ? 1 : 0) * m;
  });
}
