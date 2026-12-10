import React, { useEffect } from 'react';
import { X, Shield, FileText, ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';

export type LegalDocType = 'terms' | 'privacy';

interface LegalDocsContentProps {
  docType: LegalDocType;
  onSwitchDoc: (next: LegalDocType) => void;
}

export function LegalDocsContent({ docType, onSwitchDoc }: LegalDocsContentProps) {
  return (
    <div className="space-y-5">
      {/* Document Tabs */}
      <div className="inline-flex p-1 rounded-xl bg-midnight-950 border border-midnight-800 gap-1">
        <button
          type="button"
          onClick={() => onSwitchDoc('terms')}
          className={`px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition cursor-pointer ${
            docType === 'terms'
              ? 'bg-gold-500 text-midnight-950 shadow-sm'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>Terms of Use</span>
        </button>
        <button
          type="button"
          onClick={() => onSwitchDoc('privacy')}
          className={`px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition cursor-pointer ${
            docType === 'privacy'
              ? 'bg-gold-500 text-midnight-950 shadow-sm'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Shield className="w-3.5 h-3.5" />
          <span>Privacy Policy</span>
        </button>
      </div>

      {docType === 'terms' ? (
        <article className="space-y-4 text-xs md:text-sm text-slate-300 leading-relaxed">
          <div className="border-b border-midnight-800 pb-3">
            <h2 className="text-lg md:text-xl font-display font-bold text-white">
              Church Master Pro — Terms of Use
            </h2>
            <p className="text-[11px] text-slate-400 mt-1">
              Effective Date: January 1, 2026 • Published by Comfort Designs
            </p>
          </div>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              1. Acceptance of Terms
            </h3>
            <p>
              By creating a church workspace, signing in to an authorized account, or using Church Master Pro (the
              &ldquo;Service&rdquo;), you and the church organization you represent agree to comply with these Terms
              of Use. If you do not agree, do not access or use the Service.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              2. Multi-Tenant Church Workspaces &amp; Roles
            </h3>
            <p>
              Each church organization operates inside an isolated workspace identified by a unique Workspace ID. Church
              Administrators and Secretaries are responsible for provisioning user accounts accurately and assigning
              appropriate access roles:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-slate-300/90">
              <li><strong>Church Admin:</strong> Full read/write access, user lifecycle management, and workspace reset controls.</li>
              <li><strong>Secretary:</strong> Full operational access to members, events, Bible study, church profile, and non-admin user provisioning, with read-only access to Accounting.</li>
              <li><strong>Finance Secretary:</strong> Full access to Accounting, Events, Event Contribution Targets, Member Contribution Analysis, and financial reports (restricted from user account creation).</li>
              <li><strong>Treasurer:</strong> Full access to Accounting records and financial reporting only, with read-only access elsewhere.</li>
              <li><strong>Standard Member:</strong> Read-only access across authorized workspace views.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              3. Account Credentials &amp; PIN Security
            </h3>
            <p>
              Users provisioned by an Admin or Secretary receive an initial 4-digit PIN and are prompted upon first
              sign-in to replace it with their own secret 4-digit PIN (with an optional election to keep the initial PIN,
              which carries higher risk). Sessions remain active for up to 60 minutes of inactivity before requiring PIN
              re-verification. Users are responsible for safeguarding their credentials and signing out on shared devices.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              4. Church Data Ownership &amp; Stewardship
            </h3>
            <p>
              Your church retains full ownership of all congregation directories, attendance/event schedules, accounting
              ledgers, study notes, and uploaded church branding assets stored in your workspace. You are solely
              responsible for verifying the accuracy of financial entries, receipts, and member records, as well as
              maintaining periodic local exports (CSV/PDF/JSON) for independent church governance.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              5. Offline Storage &amp; Cloud Synchronization
            </h3>
            <p>
              Church Master Pro stores an encrypted/isolated offline copy in your browser&rsquo;s IndexedDB to support
              uninterrupted ministry use without internet connectivity. Changes queued offline synchronize with the
              cloud database once connectivity and a valid workspace session are present. Conflict resolution favors the
              latest authorized server update per record.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              6. Acceptable Use &amp; Service Availability
            </h3>
            <p>
              You agree not to attempt unauthorized access to other church workspaces, bypass role-based permissions, or
              upload unlawful or infringing content. While we strive for continuous reliability, the Service is provided
              &ldquo;as is&rdquo; without warranties of uninterrupted uptime or zero data loss beyond standard backup
              safeguards.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              7. Support &amp; Contact
            </h3>
            <p>
              For workspace assistance or inquiries regarding these Terms, contact Comfort Designs at{' '}
              <a href="tel:+263772824132" className="text-gold-400 hover:underline font-mono font-semibold">
                +263 77 282 4132
              </a>.
            </p>
          </section>
        </article>
      ) : (
        <article className="space-y-4 text-xs md:text-sm text-slate-300 leading-relaxed">
          <div className="border-b border-midnight-800 pb-3">
            <h2 className="text-lg md:text-xl font-display font-bold text-white">
              Church Master Pro — Privacy Policy
            </h2>
            <p className="text-[11px] text-slate-400 mt-1">
              Last Updated: January 1, 2026 • Comfort Designs
            </p>
          </div>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              1. Information We Collect &amp; Process
            </h3>
            <p>
              Church Master Pro processes only the information required to run your church&rsquo;s internal
              administration:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-slate-300/90">
              <li><strong>Workspace &amp; Organization Info:</strong> Church name, branch, district, province, venue, contact phone/email, and uploaded church logo.</li>
              <li><strong>User Account Details:</strong> Full name, username, assigned role, optional compressed profile photo, and cryptographically hashed PIN verifiers.</li>
              <li><strong>Congregation &amp; Ministry Records:</strong> Member names, gender, ministry group, contact details, dates of birth, event schedules, and contribution/accounting records entered by authorized officers.</li>
              <li><strong>Study &amp; Offline Modules:</strong> Downloaded open-source Bible translations, personal study notes, highlights, bookmarks, and group reading progress.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              2. How Information Is Used &amp; Shared
            </h3>
            <p>
              Your church data is used strictly to deliver directory management, event scheduling, financial ledger
              reporting, branded PDF/CSV receipts, and device notifications inside your church workspace. We never sell,
              rent, monetize, or share member directories or financial ledgers with third-party advertisers or external
              data brokers.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              3. Security Safeguards &amp; PIN Protection
            </h3>
            <p>
              Account PINs are salted and hashed with PBKDF2-SHA256 before storage—plaintext PINs are never saved on
              our servers or in browser storage. Authenticated workspace sessions use signed, time-limited tokens stored
              in HttpOnly cookies alongside in-memory authorization checks, and every data request is scoped strictly to
              your church&rsquo;s Workspace ID and user role.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              4. Offline Browser Storage &amp; Cookies
            </h3>
            <p>
              To enable instant offline ministry access, workspace records and downloaded Bibles are cached locally in
              your browser&rsquo;s IndexedDB, alongside minimal session metadata and notification preferences in
              localStorage. Essential HttpOnly authentication cookies are used solely to maintain your 60-minute active
              session and are never used for cross-site advertising tracking.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              5. Data Retention, Export &amp; Deletion
            </h3>
            <p>
              Church Admins can export workspace records anytime via JSON, CSV, or PDF, deactivate or remove individual
              staff/member user accounts in Settings, or permanently wipe synced workspace records when retiring a
              workspace. Signing out clears local session state and terminates the active server session cookie.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gold-400">
              6. Contact for Privacy Inquiries
            </h3>
            <p>
              Congregation members requesting updates or removal of personal directory entries should contact their
              Church Admin or Secretary. Technical privacy inquiries may be directed to Comfort Designs at{' '}
              <a href="tel:+263772824132" className="text-gold-400 hover:underline font-mono font-semibold">
                +263 77 282 4132
              </a>.
            </p>
          </section>
        </article>
      )}
    </div>
  );
}

interface LegalDocsModalProps {
  docType: LegalDocType | null;
  onClose: () => void;
  onSwitchDoc: (next: LegalDocType) => void;
}

export function LegalDocsModal({ docType, onClose, onSwitchDoc }: LegalDocsModalProps) {
  useEffect(() => {
    if (!docType) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [docType, onClose]);

  if (!docType) return null;

  return (
    <div
      className="fixed inset-0 z-[360] bg-midnight-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={docType === 'terms' ? 'Terms of Use' : 'Privacy Policy'}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-midnight-900 border border-midnight-700 rounded-2xl shadow-[0_30px_80px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-5 py-4 border-b border-midnight-800 bg-midnight-950/90 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gold-500/15 border border-gold-500/30 flex items-center justify-center">
              {docType === 'terms' ? (
                <FileText className="w-4 h-4 text-gold-400" />
              ) : (
                <Shield className="w-4 h-4 text-gold-400" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Legal &amp; Governance</h3>
              <p className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">
                Church Master Pro
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-midnight-900 border border-midnight-800 text-slate-400 hover:text-white transition cursor-pointer"
            aria-label="Close legal document"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 md:p-6 overflow-y-auto custom-scrollbar flex-1">
          <LegalDocsContent docType={docType} onSwitchDoc={onSwitchDoc} />
        </div>

        <div className="px-5 py-3.5 border-t border-midnight-800 bg-midnight-950/80 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-slate-500">
            Church Master Pro • Comfort Designs
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-gold-500 hover:bg-gold-600 text-midnight-950 rounded-lg text-xs font-bold transition cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function StandaloneLegalPage({ initialDoc }: { initialDoc: LegalDocType }) {
  const [docType, setDocType] = React.useState<LegalDocType>(initialDoc);

  useEffect(() => {
    setDocType(initialDoc);
  }, [initialDoc]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-midnight-950 via-midnight-900 to-zinc-950 text-slate-200 p-4 md:p-8 flex flex-col items-center">
      <div className="w-full max-w-3xl bg-midnight-900/95 border border-midnight-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-midnight-800 bg-midnight-950/70 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/church-logo.png"
              alt="Church Master Pro"
              className="w-9 h-9 rounded-lg object-cover border border-gold-500/30"
            />
            <div>
              <h1 className="text-sm font-display font-black text-white uppercase tracking-wider">
                Church Master Pro
              </h1>
              <p className="text-[10px] text-gold-400 font-semibold uppercase tracking-widest">
                Legal Documentation
              </p>
            </div>
          </div>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-midnight-950 border border-midnight-700 hover:border-gold-500/40 text-xs font-bold text-slate-200 hover:text-gold-400 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to App</span>
          </Link>
        </div>
        <div className="p-6 md:p-8">
          <LegalDocsContent docType={docType} onSwitchDoc={setDocType} />
        </div>
      </div>
    </div>
  );
}
