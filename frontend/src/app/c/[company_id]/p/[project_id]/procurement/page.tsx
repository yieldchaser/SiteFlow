"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import SegmentedTabs from "@/components/ui/Tabs";
import Icon, { type IconName } from "@/components/marketing/Icon";

type Area = "purchase" | "subcontract";

interface Entry {
  title: string;
  hint: string;
  icon: IconName;
  href: string;
}

export default function ProjectProcurementPage() {
  const params = useParams<{ company_id: string; project_id: string }>();
  const searchParams = useSearchParams();
  const companyId = params.company_id;
  const projectId = params.project_id;
  const [area, setArea] = useState<Area>(searchParams.get("area") === "subcontract" ? "subcontract" : "purchase");

  const base = `/c/${companyId}/d`;
  const purchase: Entry[] = [
    { title: "Material Indents", hint: "Site requests for material or services that need buying.", icon: "inbox", href: `${base}/procurement?project=${projectId}&tab=indent` },
    { title: "Quotation Requests (RFQ)", hint: "Ask suppliers for rates and compare their quotes.", icon: "description", href: `${base}/procurement/rfq` },
    { title: "Purchase Orders", hint: "Orders placed with suppliers. Record deliveries (GRN) against each order.", icon: "receipt", href: `${base}/procurement?project=${projectId}&tab=po` },
    { title: "Stock Received", hint: "Material that has reached the site from your suppliers.", icon: "package", href: `${base}/procurement?project=${projectId}&tab=inventory` },
    { title: "Supplier Ledger", hint: "What you have bought and what is still to be paid.", icon: "receipt", href: `${base}/procurement?project=${projectId}&tab=ledger` },
    { title: "Delivered but Not Billed", hint: "Material received where the supplier bill has not come yet.", icon: "warning", href: `${base}/procurement?project=${projectId}&tab=unbilled` },
    { title: "Supplier Performance", hint: "How reliable each supplier has been on rate, quality and time.", icon: "star", href: `${base}/procurement/vendor-performance` },
  ];
  const subcontract: Entry[] = [
    { title: "Work Orders", hint: "Labour work given to a subcontractor, with agreed rates and quantities.", icon: "briefcase", href: `${base}/subcon?project=${projectId}` },
    { title: "RA Bills", hint: "Running bills raised by subcontractors for work done so far.", icon: "receipt", href: `${base}/billing?project=${projectId}&tab=ra-bills` },
    { title: "Daily Labour", hint: "Subcontractor labour present on site each day.", icon: "calendar", href: `${base}/subcon?project=${projectId}&tab=attendance` },
    { title: "Work Order Changes", hint: "Amendments to rates or quantities on a work order.", icon: "description", href: `${base}/subcon/work-orders/amendments?project=${projectId}` },
    { title: "Subcontractor Scorecards", hint: "How each subcontractor has performed.", icon: "star", href: `${base}/subcon/scorecards` },
  ];

  const isPurchase = area === "purchase";
  const entries = isPurchase ? purchase : subcontract;

  return (
    <div className="p-6 space-y-5">
      <div>
        <h1 className="text-lg font-bold text-foreground">Purchase and Subcontract</h1>
        <p className="text-xs text-muted mt-1">Buying from suppliers and giving work to subcontractors are kept apart, because the paperwork and bills are different.</p>
      </div>

      <SegmentedTabs
        tabs={[
          { id: "purchase", label: "Purchase", icon: <Icon name="package" className="w-3.5 h-3.5" /> },
          { id: "subcontract", label: "Subcontract", icon: <Icon name="briefcase" className="w-3.5 h-3.5" /> },
        ]}
        activeTab={area}
        onChange={(t) => setArea(t as Area)}
      />

      <p className="text-sm text-muted">
        {isPurchase
          ? "Purchase is for buying material or services from suppliers: indents, quotations, orders and deliveries."
          : "Subcontract is for labour work given to subcontractors: work orders, running bills and daily labour."}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {entries.map((e) => (
          <Link
            key={e.title}
            href={e.href}
            className="block rounded-lg border border-border-custom bg-card p-4 hover:bg-elevated transition-colors"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Icon name={e.icon} className="w-4 h-4" />
              {e.title}
            </div>
            <p className="text-xs text-muted mt-1">{e.hint}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
