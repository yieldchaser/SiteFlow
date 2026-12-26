"use client";

import React from "react";
import Link from "next/link";
import { type IconName } from "@/components/marketing/Icon";
import { startHereCategory } from "./startHere";

export interface FaqItem {
  q: string;
  a: React.ReactNode;
  text: string;
  sources: string[];
}

export interface HelpCategory {
  id: string;
  title: string;
  description: string;
  icon: IconName;
  items: FaqItem[];
}

export type FaqCategory = HelpCategory;

export interface ModuleLink {
  label: string;
  href: string;
}

export const HELP_MODULE_LINKS = (companyId: string): ModuleLink[] => {
  const p = (path: string) => `/c/${companyId}${path.startsWith("/") ? path : `/${path}`}`;
  return [
    { label: "Dashboard", href: p("/dashboard") },
    { label: "Projects", href: p("/projects") },
    { label: "Planning", href: p("/d/planning") },
    { label: "Drawings", href: p("/d/drawings") },
    { label: "DPR", href: p("/d/dpr") },
    { label: "Quality & NCR", href: p("/d/quality") },
    { label: "Safety", href: p("/d/safety") },
    { label: "Labour", href: p("/d/labour") },
    { label: "Attendance", href: p("/d/attendance") },
    { label: "Equipment", href: p("/d/equipment") },
    { label: "Production", href: p("/d/production") },
    { label: "Procurement", href: p("/d/procurement") },
    { label: "Three-Way Match", href: p("/d/three-way") },
    { label: "Materials & Stock", href: p("/materials") },
    { label: "Subcontractors", href: p("/d/subcon") },
    { label: "Cost Codes", href: p("/cost-codes") },
    { label: "Finance", href: p("/d/finance") },
    { label: "Billing", href: p("/d/billing") },
    { label: "Payroll", href: p("/d/payroll-attendance") },
    { label: "HR & Staff", href: p("/d/hr") },
    { label: "Budget", href: p("/d/budget") },
    { label: "CRM & Leads", href: p("/d/crm") },
    { label: "Library", href: p("/d/library") },
    { label: "Analytics", href: p("/analytics") },
    { label: "Reports", href: p("/reports") },
    { label: "Settings", href: p("/settings") },
  ];
};

function c(companyId: string, path: string): string {
  return `/c/${companyId}${path.startsWith("/") ? path : `/${path}`}`;
}

export function getHelpCategories(companyId: string): HelpCategory[] {
  return [
    startHereCategory(companyId),
    {
      id: "getting-started",
      title: "Getting Started",
      description: "Company setup, first project, user access, and role permissions.",
      icon: "rocket",
      items: [
        {
          q: "How do I create a company?",
          a: (
            <>
              <p>
                Sign up with a verified phone number or email address to get started.
              </p>
              <p className="mt-2">
                When you sign in without an active company, you will be directed to the onboarding screen at{" "}
                <Link className="help-link" href="/onboarding">
                  /onboarding
                </Link>
                .
              </p>
              <p className="mt-2">
                Enter your company name, phone, city, and segment (such as builder, contractor, or project management), with optional legal entity details, GSTIN, billing address, and logo.
              </p>
              <p className="mt-2">
                Saving creates your company workspace and assigns your account as the owner.
              </p>
              <p className="mt-2">
                From there you can create your first construction project from the projects directory.
              </p>
            </>
          ),
          text: "create company onboarding owner sign up gstin legal name phone city segment builder contractor setup workspace",
          sources: [
            "frontend/src/app/onboarding/page.tsx:1",
            "POST /apis/v3/auth/onboarding/create-company",
          ],
        },
        {
          q: "How do I create a project?",
          a: (
            <>
              <p>
                You will need permission to manage projects or hold the owner role in your company.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/projects")}>
                  "Projects"
                </Link>
                , and click the "+ Create Project" button in the header.
              </p>
              <p className="mt-2">
                Enter the project name, project code, state for GST place of supply, and map coordinates, along with optional client details, address, dates, and estimated value.
              </p>
              <p className="mt-2">
                Saving creates the new project workspace immediately.
              </p>
              <p className="mt-2">
                Switch your active project in the top navigation bar to begin scheduling tasks and uploading drawings.
              </p>
            </>
          ),
          text: "create project new code location lat long state place of supply site start date",
          sources: [
            "frontend/src/components/Sidebar.tsx:105",
            "frontend/src/app/c/[company_id]/projects/page.tsx:1",
            "POST /apis/v3/projects/",
          ],
        },
        {
          q: "How do I add team members?",
          a: (
            <>
              <p>
                The owner, an Admin or a Manager can add people.
              </p>
              <p className="mt-2">
                The first time, open{" "}
                <Link className="help-link" href={c(companyId, "/settings?tab=roles")}>
                  Settings
                </Link>
                , choose "Roles & Access" and press "Add standard roles". This adds the usual roles, such as Manager, Site Engineer, Supervisor and Accountant. You only do this once.
              </p>
              <p className="mt-2">
                Then choose the "Team" tab and press "+ Add person". Type their name and email, pick a role, and press "Send invite". The form tells you in one line what that role can do.
              </p>
              <p className="mt-2">
                They get an email with a code. Until they use it, the list shows "Invite pending" next to their name, and you can press "Resend invite" if they lost the email.
              </p>
              <p className="mt-2">
                Site workers whose attendance you mark do not need a login at all. Add them as staff under HR instead.
              </p>
            </>
          ),
          text: "add team members invite user staff assign role email code invite pending resend add person standard roles supervisor engineer accountant",
          sources: [
            "frontend/src/components/rbac/TeamSection.tsx:230",
            "frontend/src/app/c/[company_id]/settings/page.tsx:1588",
            "POST /apis/v3/auth/team/invite",
            "POST /apis/v3/settings/roles/seed/{company_id}",
          ],
        },
        {
          q: "What can each role do?",
          a: (
            <>
              <p>
                Owner and Admin: everything, including company settings. Only the owner or an Admin can make someone else an Admin.
              </p>
              <p className="mt-2">
                Manager: runs projects end to end, approves, and adds people. Sees payroll but cannot run it. Project partner is the same, without adding people.
              </p>
              <p className="mt-2">
                Accountant: accounts, bills and budgets, with approvals. Associate HR: staff records, attendance and payroll.
              </p>
              <p className="mt-2">
                Site Engineer: progress, quality, safety, drawings, attendance and materials. Sees the BOQ and bills, not accounts or payroll.
              </p>
              <p className="mt-2">
                Supervisor: marks attendance and logs progress, quality and safety. No money pages, and staff salaries stay hidden.
              </p>
              <p className="mt-2">
                Client and Sub Contractor: can look at projects, reports and drawings, and change nothing. Viewer: can look at everything and change nothing.
              </p>
              <p className="mt-2">
                Pages outside someone&apos;s role are hidden from their menu. If they open one from a saved link, they see a short note saying it is not part of their role.
              </p>
            </>
          ),
          text: "what can each role do owner admin manager accountant site engineer supervisor client sub contractor viewer associate hr project partner permissions access pages",
          sources: [
            "frontend/src/components/rbac/TeamSection.tsx:32",
            "frontend/src/components/rbac/PageAccessGuard.tsx:30",
            "backend/app/permissions.py:170",
          ],
        },
        {
          q: "How do roles and permissions work?",
          a: (
            <>
              <p>
                Each person has one role, and the role decides which pages they see and what they can change.
              </p>
              <p className="mt-2">
                To change someone&apos;s role, open{" "}
                <Link className="help-link" href={c(companyId, "/settings?tab=team")}>
                  Settings
                </Link>
                , choose "Team" and pick a new role next to their name. It applies the next time their screen loads.
              </p>
              <p className="mt-2">
                To make your own role, open "Roles & Access", add a role and tick what it may see, change and approve in each area. A role you made yourself can be deleted.
              </p>
              <p className="mt-2">
                A Manager can add people and change roles, but cannot give anyone full access, and cannot change or remove the owner or an Admin.
              </p>
            </>
          ),
          text: "roles permissions access control custom role change role team admin manager delete role",
          sources: [
            "frontend/src/app/c/[company_id]/settings/page.tsx:181",
            "frontend/src/components/rbac/TeamSection.tsx:93",
            "PUT /apis/v3/settings/team/{member_id}/role",
            "POST /apis/v3/settings/roles/{company_id}",
          ],
        },
        {
          q: "How does an invited person sign in?",
          a: (
            <>
              <p>
                They open the SiteFlow sign-in page and press "Added by your company? Have an invite code?" under the sign-in box. The link in the invite email opens the same screen.
              </p>
              <p className="mt-2">
                They enter the email the invite went to, the code from the email, and choose a password. The code works for 7 days.
              </p>
              <p className="mt-2">
                From then on they sign in with that email and password and land straight in your company with their role. They are not asked to set up a company of their own.
              </p>
              <p className="mt-2">
                If the code runs out, press "Resend invite" next to their name in the Team list and a fresh code goes out.
              </p>
            </>
          ),
          text: "invited person sign in invite code accept invitation password first login expired code resend",
          sources: [
            "frontend/src/app/login/page.tsx:917",
            "frontend/src/components/rbac/TeamSection.tsx:359",
            "POST /apis/v3/auth/team/invite/accept",
          ],
        },
        {
          q: "How do I remove someone?",
          a: (
            <>
              <p>
                Open{" "}
                <Link className="help-link" href={c(companyId, "/settings?tab=team")}>
                  Settings
                </Link>
                , choose "Team", press "Remove" next to their name and confirm.
              </p>
              <p className="mt-2">
                They can no longer open the company. What they recorded, such as attendance, progress reports and photos, stays.
              </p>
              <p className="mt-2">
                You cannot remove yourself or the owner. Only the owner or an Admin can remove an Admin.
              </p>
            </>
          ),
          text: "remove team member delete user revoke access leave company left",
          sources: [
            "frontend/src/components/rbac/TeamSection.tsx:365",
            "DELETE /apis/v3/settings/team/{member_id}",
          ],
        },
        {
          q: "Can I limit someone to certain projects?",
          a: (
            <>
              <p>
                Yes. Open Settings, then Team, find the person and press Change under Projects. Pick &quot;Only the ones I tick&quot;, tick their sites and save. From their next page they only see those projects, and the others are closed to them even if someone sends them a link.
              </p>
              <p className="mt-2">
                New projects are not added for them on their own. When you start a new site, come back and tick it for the people who should work on it.
              </p>
              <p className="mt-2">
                The owner and anyone with full access, such as an Admin, always see every project. Company-wide pages like Finance and Reports add up all projects, so give site staff a role without money pages, like Supervisor.
              </p>
            </>
          ),
          text: "limit restrict person to project site only one project access per project client",
          sources: [
            "frontend/src/components/rbac/TeamSection.tsx:451",
            "PUT /apis/v3/settings/team/{member_id}/projects",
            "frontend/src/app/c/[company_id]/settings/page.tsx:182",
          ],
        },
      ],
    },
    {
      id: "planning-dpr",
      title: "Project Planning & DPR",
      description: "BOQ imports, task scheduling, Gantt milestones, and daily progress logs.",
      icon: "calendar",
      items: [
        {
          q: "How do I import a BOQ?",
          a: (
            <>
              <p>
                You will need a project open and permission to edit budgets.
              </p>
              <p className="mt-2">
                Open the project from{" "}
                <Link className="help-link" href={c(companyId, "/projects")}>
                  "Projects"
                </Link>
                , go to its BOQ tab and press "Import Excel". Choose the sheet your client sent. It needs columns for the item, unit, quantity and rate, and there is a sample sheet to download if you want to see the layout.
              </p>
              <p className="mt-2">
                Choose an existing BOQ or make a new one. SiteFlow shows how many items it found and the total value. Check that against your sheet, then press "Bring in".
              </p>
              <p className="mt-2">
                If the client sends a revised sheet, import it into the same BOQ and choose whether to replace the old items or add to them. "Export Excel" and "Download PDF" give you a copy to send out. You can also type lines one by one with "+ Add Item".
              </p>
              <p className="mt-2">
                The import checks each cost code against your library and lists any row it could not read.
              </p>
            </>
          ),
          text: "import boq bill of quantities excel xlsx rate qty unit supply installation cost code items upload",
          sources: [
            "frontend/src/components/Sidebar.tsx:308",
            "frontend/src/app/c/[company_id]/p/[project_id]/boq/page.tsx:1",
            "POST /apis/v3/budgeting/boq/import",
          ],
        },
        {
          q: "How do I set up a budget and cost codes?",
          a: (
            <>
              <p>
                You will need an active project selected and permission to edit finance or budgets.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/budget")}>
                  "Budget"
                </Link>
                , and click the "+ Set Budget" button.
              </p>
              <p className="mt-2">
                Choose the project and set budget limits across major expense heads like materials, labour, subcontractors, and equipment.
              </p>
              <p className="mt-2">
                Saving stores your head allocations and sets the cost baseline for the project.
              </p>
              <p className="mt-2">
                From there you can track committed costs versus actual spending variance across analytical reports.
              </p>
            </>
          ),
          text: "budget cost codes allocate head material labour subcon equipment variance committed actual",
          sources: [
            "frontend/src/components/Sidebar.tsx:308",
            "frontend/src/app/c/[company_id]/d/budget/page.tsx:1",
            "POST /apis/v3/budgeting/allocation",
          ],
        },
        {
          q: "How do I plan tasks and view the Gantt chart?",
          a: (
            <>
              <p>
                You will need an active project selected and permission to view planning.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Projects & Planning", and select{" "}
                <Link className="help-link" href={c(companyId, "/d/planning")}>
                  "Planning"
                </Link>
                . Choose the "Tasks" tab.
              </p>
              <p className="mt-2">
                Enter the task name, start date, and duration in days, and optionally the task it sits under, priority, assigned teammate, and linked BOQ items.
              </p>
              <p className="mt-2">
                Press "Save Task" and it joins the plan, with its bar on the timeline.
              </p>
              <p className="mt-2">
                Link dependencies between tasks to automatically calculate your critical path and schedule float.
              </p>
            </>
          ),
          text: "planning tasks gantt chart schedule duration start date wbs cpm critical path dependencies",
          sources: [
            "frontend/src/components/Sidebar.tsx:113",
            "frontend/src/app/c/[company_id]/d/planning/gantt/page.tsx:1",
            "POST /apis/v3/planning/tasks",
          ],
        },
        {
          q: "What are milestones, baseline and lookahead?",
          a: (
            <>
              <p>
                You will need a planning schedule set up for your selected project.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/planning")}>
                  "Planning"
                </Link>
                , and choose the "Milestones", "Original Plan" or "Next 14 Days" tab.
              </p>
              <p className="mt-2">
                Enter the milestone name, target date, and type (such as start, inspection, critical, payment, or handover).
              </p>
              <p className="mt-2">
                Clicking "Save Milestone" records key dates, while setting a baseline creates a frozen snapshot of your schedule to track project slippage.
              </p>
              <p className="mt-2">
                Use the lookahead view to review short-term execution commitments with site supervisors.
              </p>
            </>
          ),
          text: "milestones baseline lookahead slippage schedule snapshot critical handover payment inspection",
          sources: [
            "frontend/src/components/Sidebar.tsx:113",
            "frontend/src/app/c/[company_id]/d/planning/gantt/page.tsx:1",
            "POST /apis/v3/planning/milestones",
          ],
        },
        {
          q: "How do I record a Daily Progress Report (DPR)?",
          a: (
            <>
              <p>
                You will need an active project selected, and the entry date must fall within your company's allowed back-dating window.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Site Operations", and select{" "}
                <Link className="help-link" href={c(companyId, "/d/dpr")}>
                  "DPR"
                </Link>
                . Click "+ Create DPR".
              </p>
              <p className="mt-2">
                Enter the report date and executed quantity, with optional task links, weather conditions, worker counts, consumed materials, site photos, and notes.
              </p>
              <p className="mt-2">
                Saving records the daily log, updates cumulative project progress, and draws down warehouse stock for materials consumed.
              </p>
              <p className="mt-2">
                Review daily site logs on the dashboard summary or export clean CSV reports for your client.
              </p>
            </>
          ),
          text: "dpr daily progress report site log weather workers executed qty materials consumed photos",
          sources: [
            "frontend/src/components/Sidebar.tsx:151",
            "frontend/src/app/c/[company_id]/d/dpr/page.tsx:1",
            "POST /apis/v3/dpr",
          ],
        },
      ],
    },
    {
      id: "procurement-materials",
      title: "Procurement & Materials",
      description: "Material indents, purchase orders, goods receipts, and 3-way matching.",
      icon: "trolley",
      items: [
        {
          q: "How does indent to PO to GRN to three-way match work?",
          a: (
            <>
              <p>
                Here is the whole path for buying material, start to finish.
              </p>
              <p className="mt-2">
                1. The site raises a material indent in{" "}
                <Link className="help-link" href={c(companyId, "/d/procurement")}>
                  Procurement
                </Link>
                , and someone approves it.
              </p>
              <p className="mt-2">
                2. On the approved indent, click "Raise PO". Pick the supplier and enter the rate. You cannot order more than the indent approved.
              </p>
              <p className="mt-2">
                3. Approve the PO. When the lorry arrives, click "Record GRN" on the PO and enter what actually came. Part deliveries are fine.
              </p>
              <p className="mt-2">
                4. When the supplier&apos;s bill comes, enter it as a Material Purchase on the project&apos;s Transaction page. The supplier must be on the project&apos;s Party tab first.
              </p>
              <p className="mt-2">
                5. In{" "}
                <Link className="help-link" href={c(companyId, "/d/three-way")}>
                  Three-Way Match
                </Link>
                , pick the PO, the GRN and the bill. SiteFlow checks the bill against the value of the goods received, with GST, and shows any difference.
              </p>
              <p className="mt-2">
                6. Approve the bill in Finance. Then add a Payment Out to the supplier on the project&apos;s Transaction page. It is set against their approved bills, oldest first, and the bill shows as Paid.
              </p>
            </>
          ),
          text: "procurement workflow indent po grn three way match reconciliation goods receipt purchase order invoice",
          sources: [
            "frontend/src/components/Sidebar.tsx:237",
            "frontend/src/app/c/[company_id]/d/three-way/page.tsx:1",
            "frontend/src/app/c/[company_id]/d/procurement/page.tsx:1035",
            "GET /apis/v3/three-way/pos/{company_id}",
          ],
        },
        {
          q: "How do I create a purchase order?",
          a: (
            <>
              <p>
                The supplier must be in your Party Library first.
              </p>
              <p className="mt-2">
                If the material came through an indent, open the Indent tab in{" "}
                <Link className="help-link" href={c(companyId, "/d/procurement")}>
                  Procurement
                </Link>{" "}
                and click "Raise PO" on the approved indent. The items and quantities are filled in for you. Otherwise click "+ Purchase Order".
              </p>
              <p className="mt-2">
                Pick the supplier and enter the rate and GST for each line. Leave the PO number blank and the next number is given. The total with GST shows before you save.
              </p>
              <p className="mt-2">
                The PO is saved as a draft. Click "Approve" on it, and then "Record GRN" when the goods arrive.
              </p>
            </>
          ),
          text: "create purchase order po vendor supplier rate items gst delivery terms approve procurement",
          sources: [
            "frontend/src/components/Sidebar.tsx:229",
            "frontend/src/app/c/[company_id]/d/procurement/page.tsx:1",
            "POST /apis/v3/procurement/pos",
            "POST /apis/v3/procurement/pos/{po_id}/approve",
          ],
        },
        {
          q: "How do I run a Request for Quotation (RFQ)?",
          a: (
            <>
              <p>
                You will need suppliers registered in your library with email addresses or phone numbers.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/procurement")}>
                  "Procurement"
                </Link>
                , open RFQ Management, and click "+ Create RFQ".
              </p>
              <p className="mt-2">
                Enter the RFQ title, due date, participating vendors, and material line items with required quantities and specifications.
              </p>
              <p className="mt-2">
                Saving publishes the package and creates comparative bid entry sheets.
              </p>
              <p className="mt-2">
                Record supplier price responses to view a side-by-side commercial comparison and convert the winning bid into a purchase order.
              </p>
            </>
          ),
          text: "rfq request for quotation vendor comparison bid evaluation commercial procurement tender",
          sources: [
            "frontend/src/components/Sidebar.tsx:229",
            "frontend/src/app/c/[company_id]/d/procurement/rfq/page.tsx:1",
            "POST /apis/v3/procurement/rfq",
          ],
        },
        {
          q: "How do I manage inventory and warehouse?",
          a: (
            <>
              <p>
                You will need warehouse locations and materials set up for your project.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Procurement & Materials", and select{" "}
                <Link className="help-link" href={c(companyId, "/materials")}>
                  "Materials & Stock"
                </Link>
                .
              </p>
              <p className="mt-2">
                Select the material, source warehouse or project, destination, and transfer quantity.
              </p>
              <p className="mt-2">
                Posting a movement records the stock transaction and updates available and on-hand balances with negative stock protection.
              </p>
              <p className="mt-2">
                Track minimum reorder alerts and compare ongoing consumption against project estimates.
              </p>
            </>
          ),
          text: "inventory warehouse stock material transfer issue receipt stock balance negative stock lock",
          sources: [
            "frontend/src/components/Sidebar.tsx:245",
            "frontend/src/app/c/[company_id]/materials/page.tsx:1",
            "POST /apis/v3/procurement/transactions",
          ],
        },
      ],
    },
    {
      id: "finance-billing",
      title: "Finance & Billing",
      description: "Vendor bills, subcontractor RA bills, payments, cashbook, and P&L.",
      icon: "currency_rupee",
      items: [
        {
          q: "How do I record a vendor bill?",
          a: (
            <>
              <p>
                You will need an active project selected and the vendor registered in your library.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Finance & Billing", select{" "}
                <Link className="help-link" href={c(companyId, "/d/billing")}>
                  "Billing & Invoices"
                </Link>
                , and click "+ Submit RA Bill".
              </p>
              <p className="mt-2">
                Select the vendor, enter the invoice number, invoice date, type ("material" or "subcon"), and the subtotal amount, with optional GST rates, deduction amounts (TDS and retention), and pre-tax deduction options.
              </p>
              <p className="mt-2">
                Saving creates the bill in pending status and calculates statutory deductions automatically.
              </p>
              <p className="mt-2">
                From there you can perform three-way matching against purchase orders and goods receipts before approving for payment.
              </p>
            </>
          ),
          text: "record vendor bill invoice material subtotal gst tds retention statutory deductions",
          sources: [
            "frontend/src/components/Sidebar.tsx:283",
            "frontend/src/app/c/[company_id]/d/billing/page.tsx:1",
            "POST /apis/v3/billing/bills",
          ],
        },
        {
          q: "How do subcontractor work orders and RA bills work (TDS and retention)?",
          a: (
            <>
              <p>
                You will need the subcontractor registered in your library with an active work order agreement.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Finance & Billing", select{" "}
                <Link className="help-link" href={c(companyId, "/d/billing")}>
                  "Billing & Invoices"
                </Link>
                , and choose the "RA Bills (Subcon)" tab. Click "+ Submit RA Bill".
              </p>
              <p className="mt-2">
                Choose the subcontractor, enter the invoice number, date, gross certified amount, and GST rate, with configured retention percentage and TDS tax section.
              </p>
              <p className="mt-2">
                Saving with invoice type "subcon" calculates retention and TDS on the pre-tax base according to statutory rules.
              </p>
              <p className="mt-2">
                Track retained balances in the retention register for release upon completion of the defect liability period.
              </p>
            </>
          ),
          text: "subcontractor ra bill running account work order tds retention defect liability certified amount",
          sources: [
            "frontend/src/components/Sidebar.tsx:283",
            "frontend/src/app/c/[company_id]/d/billing/page.tsx:1",
            "POST /apis/v3/billing/bills",
          ],
        },
        {
          q: "How do I make a payment or raise a payment request?",
          a: (
            <>
              <p>
                You will need a bank or cash account set up first, and permission to edit finance.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/finance")}>
                  "Finance"
                </Link>
                , choose the "Payment Requests" tab, and click "+ Create Payment Request".
              </p>
              <p className="mt-2">
                Fill in the party, whether the payment is "in" for client receipts or "out" for vendor payouts, the amount, the payment method (Bank Transfer, Cheque, UPI, or Cash), and the payment date.
              </p>
              <p className="mt-2">
                Saving records the transaction against that party and updates the account balance.
              </p>
              <p className="mt-2">
                From there you can link the payout to open vendor bills or review updated party statement balances.
              </p>
            </>
          ),
          text: "make payment payment request voucher bank transfer cheque cashbook payout receipt ledger",
          sources: [
            "frontend/src/components/Sidebar.tsx:276",
            "frontend/src/app/c/[company_id]/d/finance/page.tsx:1",
            "POST /apis/v3/finance/payments",
          ],
        },
        {
          q: "What is the cashbook?",
          a: (
            <>
              <p>
                You will need team members assigned site cash handling limits.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/finance")}>
                  "Finance"
                </Link>
                , and choose the "Cashbook" tab.
              </p>
              <p className="mt-2">
                Use the cashbook for peer-to-peer transfers between team members, petty cash expenses, receipt image uploads, and daily site cash reconciliations.
              </p>
              <p className="mt-2">
                Submitting a transfer debits the sender's wallet balance and credits the recipient immediately.
              </p>
              <p className="mt-2">
                Settle site expenses against approved expense vouchers and maintain daily cash tallies.
              </p>
            </>
          ),
          text: "cashbook petty cash p2p transfer site expenses cash wallet peer to peer finance",
          sources: [
            "frontend/src/components/Sidebar.tsx:276",
            "frontend/src/app/c/[company_id]/d/finance/page.tsx:1",
            "POST /apis/v3/finance/cashbook/p2p",
          ],
        },
        {
          q: "How do multi-level approvals work?",
          a: (
            <>
              <p>
                You will need permission to manage settings or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Setup & Config", select{" "}
                <Link className="help-link" href={c(companyId, "/settings")}>
                  "Settings"
                </Link>
                , and choose the "Multi Level Approval" tab. Click "Publish Rule Block".
              </p>
              <p className="mt-2">
                Select the module (such as purchase orders, bills, indents, or payments), set the minimum amount threshold, and arrange the approval role sequence from Level 1 upwards.
              </p>
              <p className="mt-2">
                Saving publishes the approval hierarchy for amount-based routing.
              </p>
              <p className="mt-2">
                Note: The approval rules defined here are not applied to transactions that fall outside the configured threshold.
              </p>
              <p className="mt-2">
                Transactions meeting the threshold trigger review alerts to authorized approvers before advancing to execution.
              </p>
            </>
          ),
          text: "multi level approvals workflow rules hierarchy threshold po bill indent authorization",
          sources: [
            "frontend/src/components/Sidebar.tsx:378",
            "frontend/src/app/c/[company_id]/settings/page.tsx:1",
            "POST /apis/v3/settings/approval-rules/{company_id}",
          ],
        },
        {
          q: "How do I see a project profit and loss?",
          a: (
            <>
              <p>
                You will need permission to view company reports.
              </p>
              <p className="mt-2">
                Open the sidebar, and select{" "}
                <Link className="help-link" href={c(companyId, "/analytics")}>
                  "Analytics"
                </Link>
                .
              </p>
              <p className="mt-2">
                Project profit is calculated by subtracting direct costs (materials issued, labour paid, subcontractor certified bills, and equipment hire) and indirect overheads from certified revenue.
              </p>
              <p className="mt-2">
                Opening the dashboard displays real-time gross margin percentages, category expense distributions, and budget variance summaries.
              </p>
              <p className="mt-2">
                Drill down into individual cost items through the detailed cost code expense reports.
              </p>
            </>
          ),
          text: "profit and loss pnl analytics revenue expenses direct costs gross margin financial reports",
          sources: [
            "frontend/src/components/Sidebar.tsx:82",
            "frontend/src/app/c/[company_id]/analytics/page.tsx:1",
            "GET /apis/v3/analytics/company/{company_id}",
          ],
        },
      ],
    },
    {
      id: "workforce-hr",
      title: "Workforce & HR",
      description: "Employee onboarding, site attendance, labour muster, payroll, and leave.",
      icon: "group",
      items: [
        {
          q: "How do I add employees?",
          a: (
            <>
              <p>
                You will need permission to edit payroll or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Finance & Billing", select{" "}
                <Link className="help-link" href={c(companyId, "/d/hr")}>
                  "HR & Staff"
                </Link>
                , and click "+ Add Staff".
              </p>
              <p className="mt-2">
                Enter the employee's full name, monthly salary, and job designation, with optional project assignments, phone, email, UAN for provident fund, PAN, bank details, and joining date.
              </p>
              <p className="mt-2">
                Saving creates the employee profile and structures their monthly earnings components.
              </p>
              <p className="mt-2">
                Configure geofenced mobile attendance punching or biometric logging for daily tracking.
              </p>
            </>
          ),
          text: "add employee staff hr onboarding salary designation uan pan bank details",
          sources: [
            "frontend/src/components/Sidebar.tsx:300",
            "frontend/src/app/c/[company_id]/d/hr/page.tsx:1",
            "POST /apis/v3/hr/employees",
          ],
        },
        {
          q: "How does a supervisor mark attendance?",
          a: (
            <>
              <p>
                Workers do not need a login. Add each worker once as staff under HR, with the project they work on.
              </p>
              <p className="mt-2">
                Give the person who marks attendance the Supervisor or Site Engineer role. On their phone they open{" "}
                <Link className="help-link" href={c(companyId, "/d/attendance")}>
                  Attendance
                </Link>
                , make sure the right project is picked at the bottom of the menu, choose the worker under "Select Staff / Labor Employee" and press "Clock Punch In". At the end of the day they press "Clock Punch Out".
              </p>
              <p className="mt-2">
                The phone must allow SiteFlow to use its location, or the punch is not saved. If the project has map coordinates, a punch from outside the site boundary is saved as Off-Site so you can check it.
              </p>
              <p className="mt-2">
                Supervisors see names and trades only, never salaries. Each punch counts on the Indian calendar day it was made, even just after midnight, and feeds the monthly payroll.
              </p>
              <p className="mt-2">
                No phones on site? Mark the register from the office instead. Open{" "}
                <Link className="help-link" href={c(companyId, "/d/payroll-attendance")}>
                  Payroll
                </Link>
                , choose the Attendance tab and Site Staff, and pick the date. Set the few people who were absent, on half day or on leave, then click the &quot;Mark the other ... present&quot; button for everyone else. These entries show who marked them, so they are not mistaken for phone punches.
              </p>
            </>
          ),
          text: "supervisor mark attendance worker punch in punch out labour daily site staff who can mark attendance phone location register muster no phone half day office",
          sources: [
            "frontend/src/app/c/[company_id]/d/attendance/page.tsx:691",
            "frontend/src/app/c/[company_id]/d/attendance/page.tsx:1384",
            "POST /apis/v3/hr/attendance/punch",
            "GET /apis/v3/hr/employees/{project_id}",
          ],
        },
        {
          q: "How does site attendance and geofencing work?",
          a: (
            <>
              <p>
                Set the site location first: on the Attendance page press Site location and enter the site's GPS coordinates and boundary radius.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Site Operations", and select{" "}
                <Link className="help-link" href={c(companyId, "/d/attendance")}>
                  "Attendance"
                </Link>
                .
              </p>
              <p className="mt-2">
                Mobile punch requests record real-time GPS coordinates, which the system validates against the project location to flag any out-of-boundary punches.
              </p>
              <p className="mt-2">
                Saving a punch records the exact time, punch type (in or out), and location verification status.
              </p>
              <p className="mt-2">
                Verified attendance logs feed directly into your monthly payroll calculations.
              </p>
            </>
          ),
          text: "site attendance geofencing gps radius punch in punch out mobile face recognition haversine",
          sources: [
            "frontend/src/components/Sidebar.tsx:183",
            "frontend/src/app/c/[company_id]/d/attendance/page.tsx:1",
            "POST /apis/v3/hr/attendance/punch",
          ],
        },
        {
          q: "How do timesheets and labour records work?",
          a: (
            <>
              <p>
                You will need active subcontractor parties and daily labour deployment at the site.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/labour")}>
                  "Labour"
                </Link>
                , choose the "Muster Roll" tab, and click "+ Add Muster".
              </p>
              <p className="mt-2">
                Select the project, date, trade category (such as mason, carpenter, or helper), and worker headcount, along with optional overtime hours and subcontractor assignments.
              </p>
              <p className="mt-2">
                Saving logs the daily shift counts and updates your statutory labour compliance registers.
              </p>
              <p className="mt-2">
                Compare actual worker deployment against daily progress reports and productivity benchmarks.
              </p>
            </>
          ),
          text: "labour management muster roll timesheet headcount trade mason carpenter bocw overtime",
          sources: [
            "frontend/src/components/Sidebar.tsx:175",
            "frontend/src/app/c/[company_id]/d/labour/page.tsx:1",
            "POST /apis/v3/labour/muster-roll",
          ],
        },
        {
          q: "How do I run payroll and get payslips?",
          a: (
            <>
              <p>
                First mark the whole month&apos;s attendance. Pay is worked out from it: a present day or a paid leave counts as one day, a half day as half, and an unmarked day as nothing.
              </p>
              <p className="mt-2">
                Set your weekly off once under Settings, Holiday &amp; Weekoff. Without it every day of the month counts as a working day and everyone looks short.
              </p>
              <p className="mt-2">
                Then open the sidebar, go to &quot;Finance &amp; Billing&quot;, select{" "}
                <Link className="help-link" href={c(companyId, "/d/hr")}>
                  &quot;HR &amp; Staff&quot;
                </Link>
                {" "}and choose the &quot;Payroll Runs&quot; tab. Pick the month, check the working days shown, and click &quot;Run Payroll&quot;.
              </p>
              <p className="mt-2">
                Each person gets basic, HRA and allowances for the days worked, less their PF, ESI and TDS. The company&apos;s own PF and ESI share is shown on the payslip separately, since it is not cut from the salary.
              </p>
              <p className="mt-2">
                Click a name to see the payslip and print it or save it as a PDF. If the numbers are wrong, fix the attendance, click &quot;Undo run&quot; and run the month again. Once the PF or ESI return for that month is marked filed, the run can no longer be undone.
              </p>
            </>
          ),
          text: "run payroll payslips salary epf esi tds deductions basic hra half day working days weekly off undo print pdf",
          sources: [
            "frontend/src/components/Sidebar.tsx:300",
            "frontend/src/app/c/[company_id]/d/hr/page.tsx:1",
            "POST /apis/v3/hr/payroll/run",
          ],
        },
        {
          q: "How do leave templates and per-employee balances work?",
          a: (
            <>
              <p>
                You will need permission to edit payroll or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/hr")}>
                  "HR & Staff"
                </Link>
                , and choose the "Leave Management" tab.
              </p>
              <p className="mt-2">
                Create company leave templates with annual allowances and carry-forward rules for casual, sick, and earned leaves.
              </p>
              <p className="mt-2">
                Saving allocates initial leave balances to enrolled employees.
              </p>
              <p className="mt-2">
                Review and approve leave applications, with unapproved absences automatically factored into monthly payroll calculations.
              </p>
            </>
          ),
          text: "leave management templates quota sick casual earned carry forward balance hr",
          sources: [
            "frontend/src/components/Sidebar.tsx:300",
            "frontend/src/app/c/[company_id]/d/hr/page.tsx:1",
            "POST /apis/v3/hr/leave-templates/{company_id}",
          ],
        },
      ],
    },
    {
      id: "plant-equipment",
      title: "Plant & Equipment",
      description: "Fleet tracking, site deployments, fuel logs, and production batches.",
      icon: "truck",
      items: [
        {
          q: "How do I register and track equipment?",
          a: (
            <>
              <p>
                You will need permission to edit equipment or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/equipment")}>
                  "Equipment"
                </Link>
                , and click "+ Add Equipment".
              </p>
              <p className="mt-2">
                Enter the equipment name, asset code, category (such as earthmoving, concreting, or crane), and ownership type ("Owned" or "Hired"), with optional registration number, hourly hire rate, and current meter reading.
              </p>
              <p className="mt-2">
                Saving registers the machinery in "available" status.
              </p>
              <p className="mt-2">
                From there you can deploy the registered asset to any active construction site.
              </p>
            </>
          ),
          text: "register equipment asset fleet machinery owned hired excavator crane meter reading",
          sources: [
            "frontend/src/components/Sidebar.tsx:199",
            "frontend/src/app/c/[company_id]/d/equipment/page.tsx:1",
            "POST /apis/v3/equipment",
          ],
        },
        {
          q: "How do site deployments and log sheets work?",
          a: (
            <>
              <p>
                You will need the equipment asset registered and currently in "available" status.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/equipment")}>
                  "Equipment"
                </Link>
                , select the asset, and click "Deploy to Site".
              </p>
              <p className="mt-2">
                Select the target project and deployment start date, with optional operator name and initial odometer reading.
              </p>
              <p className="mt-2">
                Saving updates the asset status to "deployed" and creates an active deployment record.
              </p>
              <p className="mt-2">
                Track daily operating hours and fuel logs, and record the return upon project demobilization.
              </p>
            </>
          ),
          text: "equipment deployment deploy project site log sheet operator odometer return machinery",
          sources: [
            "frontend/src/components/Sidebar.tsx:199",
            "frontend/src/app/c/[company_id]/d/equipment/page.tsx:1",
            "POST /apis/v3/equipment/{equipment_id}/deploy",
          ],
        },
        {
          q: "How do I track fuel logs and efficiency?",
          a: (
            <>
              <p>
                The equipment must be actively deployed to a project.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/equipment")}>
                  "Equipment"
                </Link>
                , select the asset, and click "Refuel".
              </p>
              <p className="mt-2">
                Enter the project, log date, dispensed liters, and cost per liter, with optional meter readings and fuel bill receipt photos.
              </p>
              <p className="mt-2">
                Saving logs the fuel expense against the project and computes running efficiency metrics.
              </p>
              <p className="mt-2">
                Review operating fuel expenditure on your equipment profitability reports.
              </p>
            </>
          ),
          text: "fuel log equipment diesel efficiency liters cost per liter odometer running hours",
          sources: [
            "frontend/src/components/Sidebar.tsx:199",
            "frontend/src/app/c/[company_id]/d/equipment/page.tsx:1",
            "POST /apis/v3/equipment/{equipment_id}/fuel",
          ],
        },
        {
          q: "How do I manage production batches and recipes?",
          a: (
            <>
              <p>
                You will need the production module enabled on your manufacturing or batching plant project.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Site Operations", select{" "}
                <Link className="help-link" href={c(companyId, "/d/production")}>
                  "Production"
                </Link>
                , and click "+ New Recipe".
              </p>
              <p className="mt-2">
                Enter the recipe code, product name, mix type (such as concrete, asphalt, or precast), unit of measurement, and the proportioned raw materials list.
              </p>
              <p className="mt-2">
                Saving stores the mix design, and executing batches automatically deducts cement, aggregates, and admixtures from plant inventory.
              </p>
              <p className="mt-2">
                Generate batch delivery challans for site dispatch and transit tracking.
              </p>
            </>
          ),
          text: "production batch recipe concrete rmc design mix auto consumption dispatch plant",
          sources: [
            "frontend/src/components/Sidebar.tsx:207",
            "frontend/src/app/c/[company_id]/d/production/page.tsx:1",
            "POST /apis/v3/production/recipes",
          ],
        },
      ],
    },
    {
      id: "sales-crm",
      title: "Sales & CRM",
      description: "Lead capture, client quotations, pipeline stages, and rate card library.",
      icon: "sparkles",
      items: [
        {
          q: "How do I capture leads and manage the sales pipeline?",
          a: (
            <>
              <p>
                You will need permission to view CRM or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Sales & CRM", select{" "}
                <Link className="help-link" href={c(companyId, "/d/crm")}>
                  "CRM & Leads"
                </Link>
                , and click "New Lead +".
              </p>
              <p className="mt-2">
                Enter the lead title, project type (such as commercial, residential, or infrastructure), contact person, and phone number, with optional client name, estimated value, source, and pipeline stage.
              </p>
              <p className="mt-2">
                Saving creates the opportunity card on your sales pipeline board.
              </p>
              <p className="mt-2">
                Move cards across stages from initial inquiry to site visit, proposal, and won deals, and prepare client quotations directly from the lead.
              </p>
            </>
          ),
          text: "crm leads sales pipeline kanban opportunity contact client value commercial residential",
          sources: [
            "frontend/src/components/Sidebar.tsx:340",
            "frontend/src/app/c/[company_id]/d/crm/page.tsx:1",
            "POST /apis/v3/crm/leads",
          ],
        },
        {
          q: "How do I create client quotations and cost estimates?",
          a: (
            <>
              <p>
                You will need a lead created and standard rate cards configured in your library.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/crm")}>
                  "CRM & Leads"
                </Link>
                , open the lead details, switch to the "Quotation" tab, and click "New Quotation +".
              </p>
              <p className="mt-2">
                Enter the quotation subject, quote number, and line items with quantities, units, and rates, along with optional GST rates, markup percentages, discounts, and payment terms.
              </p>
              <p className="mt-2">
                Saving creates the estimate and generates a branded quotation document.
              </p>
              <p className="mt-2">
                Once approved by the client, convert the accepted quotation directly into an active project and billing invoice.
              </p>
            </>
          ),
          text: "create client quotation estimate proposal rate items markup discount convert invoice",
          sources: [
            "frontend/src/components/Sidebar.tsx:340",
            "frontend/src/app/c/[company_id]/d/crm/page.tsx:1",
            "POST /apis/v3/crm/leads/{lead_id}/quotations",
          ],
        },
        {
          q: "How does the Rate Card Library work?",
          a: (
            <>
              <p>
                You will need permission to edit library items or hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Setup & Config", select{" "}
                <Link className="help-link" href={c(companyId, "/d/library")}>
                  "Library"
                </Link>
                , and choose the "Rate Library" tab. Click "+ Add to Library".
              </p>
              <p className="mt-2">
                Enter the item name, code, unit of measurement, standard cost rate, and selling price, with optional category and description notes.
              </p>
              <p className="mt-2">
                Saving registers the master item in your company price database.
              </p>
              <p className="mt-2">
                Use your rate card library to automatically populate BOQ line items and client quotation estimates with preset rates.
              </p>
            </>
          ),
          text: "rate card library standard unit price cost rate selling rate master rates presets",
          sources: [
            "frontend/src/components/Sidebar.tsx:354",
            "frontend/src/app/c/[company_id]/d/library/page.tsx:1",
            "POST /apis/v3/library/rates",
          ],
        },
      ],
    },
    {
      id: "integrations",
      title: "Integrations & Backup",
      description: "Tally Prime XML sync, Zoho Books, Google Drive backup, and BI feeds.",
      icon: "settings",
      items: [
        {
          q: "How do I connect Tally Prime?",
          a: (
            <>
              <p>
                You will need the owner role, and Tally Prime running on your accounting computer with its XML server enabled.
              </p>
              <p className="mt-2">
                Open the sidebar, select{" "}
                <Link className="help-link" href={c(companyId, "/d/finance")}>
                  "Finance"
                </Link>
                , and choose the "Tally Sync" tab. Click "Connect Tally".
              </p>
              <p className="mt-2">
                Enter your company name in Tally, server port, or your desktop sync agent connection token.
              </p>
              <p className="mt-2">
                Saving the connection allows you to export approved vouchers and generate XML payloads with automatic voucher deduplication.
              </p>
              <p className="mt-2">
                Sync ledgers, cost centers, and vendor bills directly into your Tally Prime accounts.
              </p>
            </>
          ),
          text: "tally prime sync xml export accounting ledger cost centre voucher deduplication integration connect",
          sources: [
            "frontend/src/components/Sidebar.tsx:276",
            "frontend/src/app/c/[company_id]/d/finance/page.tsx:1",
            "POST /apis/v3/tally/connections",
          ],
        },
        {
          q: "How do I connect Zoho Books?",
          a: (
            <>
              <p>
                You will need an active Zoho Books organization and administrator access.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Setup & Config", select{" "}
                <Link className="help-link" href={c(companyId, "/settings")}>
                  "Settings"
                </Link>
                , and choose the "Integrations" tab. Under Zoho Books, click "Connect".
              </p>
              <p className="mt-2">
                Authorize the connection through the Zoho sign-in window to link your accounting organization.
              </p>
              <p className="mt-2">
                Saving the authorization enables automatic synchronization of approved vendor bills and customer invoices with your chart of accounts.
              </p>
              <p className="mt-2">
                Check real-time sync status badges directly on your bills and invoices registers.
              </p>
            </>
          ),
          text: "zoho books connect oauth sync invoices bills chart of accounts integration",
          sources: [
            "frontend/src/components/Sidebar.tsx:378",
            "frontend/src/app/c/[company_id]/settings/page.tsx:1",
            "GET /apis/v3/integrations/zoho-books/authorize",
          ],
        },
        {
          q: "How do Google Drive backup and Google Sheets export work?",
          a: (
            <>
              <p>
                You will need a Google account authorized by your company administrator.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Setup & Config", select{" "}
                <Link className="help-link" href={c(companyId, "/settings")}>
                  "Settings"
                </Link>
                , and choose the "Integrations" tab. Under Google Drive, click "Connect".
              </p>
              <p className="mt-2">
                Connect your account to enable daily automated backups of your documents and databases, along with one-click spreadsheet exports for attendance and payroll registers.
              </p>
              <p className="mt-2">
                Authorizing links your designated Drive folder for encrypted automated archives.
              </p>
              <p className="mt-2">
                Run a test backup to confirm destination folder synchronization.
              </p>
            </>
          ),
          text: "google drive backup google sheets export cloud backup automated archive spreadsheets integrations",
          sources: [
            "frontend/src/components/Sidebar.tsx:378",
            "frontend/src/app/c/[company_id]/settings/page.tsx:1",
            "GET /apis/v3/integrations/google-drive/authorize",
          ],
        },
        {
          q: "How do I access BI data feeds via API Key?",
          a: (
            <>
              <p>
                You will need an enterprise plan or BI integration enabled, and hold the owner role.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Setup & Config", select{" "}
                <Link className="help-link" href={c(companyId, "/settings")}>
                  "Settings"
                </Link>
                , and choose the "Integrations" tab. Under BI Data Export, enter a key label and click "Create".
              </p>
              <p className="mt-2">
                Provide a key name and choose an expiration period (such as 30 days, 90 days, 365 days, or never).
              </p>
              <p className="mt-2">
                Saving generates a secure bearer API token for live streaming into Power BI, Tableau, or custom analytics dashboards.
              </p>
              <p className="mt-2">
                Use your key to connect live data feeds for budget variance, inventory levels, and task progress.
              </p>
            </>
          ),
          text: "bi data feed api key power bi tableau live data streaming analytics export integration create",
          sources: [
            "frontend/src/components/Sidebar.tsx:378",
            "frontend/src/app/c/[company_id]/settings/page.tsx:1",
            "POST /apis/v3/integrations/bi/companies/{company_id}/keys",
          ],
        },
      ],
    },
    {
      id: "quality-safety",
      title: "Quality & Safety",
      description: "Inspection checklists, NCR resolution, incident logs, and site safety permits.",
      icon: "check_circle",
      items: [
        {
          q: "How do I perform quality inspections and manage NCRs?",
          a: (
            <>
              <p>
                You will need a quality checklist template set up and permission to edit quality records.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Site Operations", select{" "}
                <Link className="help-link" href={c(companyId, "/d/quality")}>
                  "Quality & NCR"
                </Link>
                , and click "+ New Inspection".
              </p>
              <p className="mt-2">
                Select the project, checklist template, inspection title, and date, with optional tower or location details, checklist photos, and item remarks.
              </p>
              <p className="mt-2">
                Saving logs the inspection, and any failed checklist items automatically raise a non-conformance report assigned to the responsible contractor.
              </p>
              <p className="mt-2">
                Track contractor corrective actions and re-inspect items before closing the report.
              </p>
            </>
          ),
          text: "quality inspections ncr non conformance report checklist pre pour tolerance site safety",
          sources: [
            "frontend/src/components/Sidebar.tsx:159",
            "frontend/src/app/c/[company_id]/d/quality/page.tsx:1",
            "POST /apis/v3/quality/inspections",
          ],
        },
        {
          q: "How do I report safety incidents and issue work permits?",
          a: (
            <>
              <p>
                You will need an active project selected and permission to edit safety records.
              </p>
              <p className="mt-2">
                Open the sidebar, navigate to "Site Operations", select{" "}
                <Link className="help-link" href={c(companyId, "/d/safety")}>
                  "Safety"
                </Link>
                , and click "+ Report Incident".
              </p>
              <p className="mt-2">
                Enter the incident title, type (such as near miss, first aid, lost time, or dangerous occurrence), severity level, description, reporting user, and incident date, with optional location tags, root cause details, and site photos.
              </p>
              <p className="mt-2">
                Saving logs the incident in open status and sends high-severity alerts to safety officers immediately.
              </p>
              <p className="mt-2">
                Record corrective actions and complete the closeout review to resolve the incident.
              </p>
            </>
          ),
          text: "safety incidents work permit near miss hazard lost time severity root cause safety officer",
          sources: [
            "frontend/src/components/Sidebar.tsx:167",
            "frontend/src/app/c/[company_id]/d/safety/page.tsx:1",
            "POST /apis/v3/safety/incidents",
          ],
        },
      ],
    },
  ];
}

export const HELP_CATEGORIES = getHelpCategories;
