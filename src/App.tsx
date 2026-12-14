import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  CalendarDays,
  Check,
  CircleAlert,
  Clock3,
  ExternalLink,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  Trophy,
  Users,
  Vote,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { backendConfigured, publicRefreshKey, supabase } from "./lib/supabase";
import { compressProfilePhoto } from "./lib/images";
import { formatFc, PRICE_PACKAGES, scoreSummary, type Discipline, type Stage } from "./lib/scoring";
import { buildHourlyScoreHistory } from "./lib/history";
import { rankByDiscipline } from "./lib/ranking";
import { dateTimeInZone, localDateTimeInZone } from "./lib/time";
import { buildXlsx } from "./lib/xlsx";

const LOGO_URL = `${import.meta.env.BASE_URL}acel-rdc-logo.jpg`;
const WHATSAPP = "https://wa.me/243986566076";
const STAGES: { id: Stage; label: string }[] = [
  { id: "semifinal", label: "Demi-finale" },
  { id: "final", label: "Finale" },
];

type View = "public" | "candidate" | "admin";
type CandidateStatus = "pending" | "approved" | "competing" | "finalist" | "eliminated" | "disabled";
type StageSummary = {
  votes: number;
  tickets: number;
  votePoints: number;
  ticketPoints: number;
  provisionalPoints: number;
  voteProgress: number;
};
type PublicCandidate = {
  id: string;
  number?: string;
  name: string;
  discipline?: Discipline;
  bio?: string;
  photoPath?: string | null;
  status: CandidateStatus;
  semifinal?: StageSummary;
  final?: StageSummary;
  performances?: Partial<Record<Stage, string | null>>;
};
type SupportTarget = { id: string; name: string; number?: string; stage: Stage };
type CandidatePortalProfile = {
  id: string;
  name: string;
  number: string | null;
  requestedNumber: string | null;
  discipline: Discipline;
  bio: string;
  phone: string;
  photoPath: string | null;
  status: CandidateStatus;
};
type OfficialEntry = {
  rank: number;
  candidateId: string;
  candidateNumber: string | null;
  name: string;
  discipline: Discipline;
  votes: number;
  tickets: number;
  votePoints: number;
  ticketPoints: number;
  juryPoints: number | null;
  totalPoints: number;
  tieBreakPriority: number | null;
};
type PublicData = {
  lastUpdated: string;
  stages: { stage: Stage; opensAt: string | null; closesAt: string | null; timezone: string }[];
  candidates: PublicCandidate[];
  officialResults: Partial<Record<Stage, { version: number; publishedAt: string; entries: OfficialEntry[] }>>;
};
type PublicDataCache = { data: PublicData; requestedAt: number };

const publicDataCacheKey = "acel-public-data-cache";

function readPublicDataCache(): PublicDataCache | null {
  try {
    const raw = window.localStorage.getItem(publicDataCacheKey);
    if (!raw) return null;
    const cache = JSON.parse(raw) as Partial<PublicDataCache>;
    if (
      typeof cache.requestedAt !== "number"
      || !Number.isFinite(cache.requestedAt)
      || cache.requestedAt <= 0
      || cache.requestedAt > Date.now()
      || !cache.data
      || typeof cache.data.lastUpdated !== "string"
      || !Array.isArray(cache.data.stages)
      || cache.data.stages.some((item) => !item || typeof item !== "object")
      || !Array.isArray(cache.data.candidates)
      || cache.data.candidates.some((item) => !item || typeof item !== "object")
      || !cache.data.officialResults
      || typeof cache.data.officialResults !== "object"
      || Array.isArray(cache.data.officialResults)
    ) return null;
    return cache as PublicDataCache;
  } catch {
    return null;
  }
}

function writePublicDataCache(data: PublicData, requestedAt: number) {
  try {
    window.localStorage.setItem(publicDataCacheKey, JSON.stringify({ data, requestedAt }));
  } catch {
    return;
  }
}

const statusLabels: Record<CandidateStatus, string> = {
  pending: "En attente de validation",
  approved: "Validé",
  competing: "En compétition",
  finalist: "Qualifié en finale",
  eliminated: "Éliminé",
  disabled: "Désactivé",
};

const candidateStatusGuidance: Record<CandidateStatus, string> = {
  pending: "Votre candidature a bien été reçue. L’équipe ACEL-RDC doit encore l’examiner.",
  approved: "Votre candidature est approuvée et votre fiche est visible sur la page publique. Le passage en compétition et les compteurs sont gérés par l’administration.",
  competing: "Votre fiche est publique. Les voix et billets sont attribués par l’administration après vérification; vous ne pouvez pas les modifier depuis votre compte.",
  finalist: "Vous êtes qualifié en finale. Le calendrier et les résultats sont communiqués et mis à jour par l’administration.",
  eliminated: "Votre participation est terminée. L’historique est conservé et la page publique affiche votre nom et votre statut.",
  disabled: "L’accès à votre candidature est désactivé. Contactez l’équipe ACEL-RDC pour toute question.",
};

function candidatePublicUrl(candidateId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("c", candidateId);
  url.hash = `c-${candidateId}`;
  return url;
}

function App() {
  const [view, setView] = useState<View>("public");
  const [stage, setStage] = useState<Stage>("semifinal");
  const [cachedPublicData] = useState(() => readPublicDataCache());
  const [data, setData] = useState<PublicData | null>(cachedPublicData?.data ?? null);
  const [publicError, setPublicError] = useState("");
  const [loading, setLoading] = useState(false);
  const lastPublicRequest = useRef(cachedPublicData?.requestedAt ?? 0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const refreshPublic = useCallback(async (manual = false) => {
    if (!supabase) return;
    if (manual) {
      const remaining = Math.ceil((60_000 - (Date.now() - lastPublicRequest.current)) / 1000);
      if (lastPublicRequest.current && remaining > 0) {
        setPublicError("Les données ont été actualisées récemment. Réessayez dans un instant.");
        return;
      }
    } else if (lastPublicRequest.current && Date.now() - lastPublicRequest.current < 60_000) {
      return;
    }

    lastPublicRequest.current = Date.now();
    setLoading(true);
    setPublicError("");
    const { data: result, error } = await supabase.functions.invoke("get-public-competition-data", {
      method: "POST",
      body: { refreshKey: publicRefreshKey() },
    });
    setLoading(false);
    if (error) {
      let detail = error.message;
      const context = "context" in error ? error.context : null;
      if (context instanceof Response) {
        const body = await context.clone().json().catch(() => null) as { code?: string; message?: string } | null;
        if (body?.code === "refresh_rate_limited") detail = "Actualisation limitée à une demande par minute. Réessayez bientôt.";
        else if (body?.message) detail = body.message;
      }
      setPublicError(`Impossible de charger les données officielles : ${detail}`);
      return;
    }
    const publicData = result as PublicData;
    setData(publicData);
    writePublicDataCache(publicData, lastPublicRequest.current);
  }, []);

  useEffect(() => {
    if (!backendConfigured || view !== "public") return;
    void refreshPublic();
    const timer = window.setInterval(() => void refreshPublic(), 10 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [refreshPublic, view]);

  const selectView = (next: View) => {
    setView(next);
    setMobileMenuOpen(false);
    if (next === "public" && !data && backendConfigured) void refreshPublic();
  };

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); selectView("public"); }}>
          <img src={LOGO_URL} alt="Logo ACEL-RDC" className="brand-logo" />
          <span className="brand-copy">
            <strong>ACEL-RDC</strong>
            <small>Excellence · Leadership · Citoyenneté</small>
          </span>
        </a>
        <button className="menu-toggle" aria-label={mobileMenuOpen ? "Fermer le menu" : "Ouvrir le menu"} onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
          {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
        <nav className={mobileMenuOpen ? "main-nav open" : "main-nav"} aria-label="Navigation principale">
          <button className={view === "public" ? "nav-link active" : "nav-link"} onClick={() => selectView("public")}>La compétition</button>
          <button className={view === "candidate" ? "nav-link active" : "nav-link"} onClick={() => selectView("candidate")}>Espace candidat</button>
          <button className={view === "admin" ? "nav-link active" : "nav-link"} onClick={() => selectView("admin")}>Administration</button>
        </nav>
      </header>

      <main>
        {view === "public" && (
          <PublicCompetition
            data={data}
            stage={stage}
            setStage={setStage}
            loading={loading}
            error={publicError}
            onRefresh={() => void refreshPublic(true)}
          />
        )}
        {view === "candidate" && <CandidatePortal />}
        {view === "admin" && <AdminWorkspace />}
      </main>
      <footer className="site-footer">
        <span>© {new Date().getFullYear()} Académie Congolaise d’Excellence et de Leadership — ACEL-RDC</span>
        <span>Plateforme officielle · 2e édition</span>
      </footer>
    </div>
  );
}

function PublicCompetition({
  data,
  stage,
  setStage,
  loading,
  error,
  onRefresh,
}: {
  data: PublicData | null;
  stage: Stage;
  setStage: (stage: Stage) => void;
  loading: boolean;
  error: string;
  onRefresh: () => void;
}) {
  const [discipline, setDiscipline] = useState<"all" | Discipline>("all");
  const [supportTarget, setSupportTarget] = useState<SupportTarget | null>(null);
  const [selectedPackageVotes, setSelectedPackageVotes] = useState<number | null>(null);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [photoError, setPhotoError] = useState("");
  const [clock, setClock] = useState(Date.now());
  const focusId = new URLSearchParams(window.location.search).get("c");
  const selectedPackage = PRICE_PACKAGES.find((item) => item.votes === selectedPackageVotes);
  const supportMessage = supportTarget
    ? [
      `Bonjour, je souhaite soutenir ${supportTarget.number ? `${supportTarget.number} ` : ""}${supportTarget.name} pour la ${STAGES.find((item) => item.id === supportTarget.stage)?.label ?? supportTarget.stage}.`,
      selectedPackage ? `Forfait choisi : ${selectedPackage.votes} voix (${formatFc(selectedPackage.price)}).` : "",
      "Après paiement manuel via M-Pesa, je vous transmettrai la preuve.",
    ].filter(Boolean).join(" ")
    : selectedPackage
      ? `Bonjour, je souhaite des renseignements sur le forfait ${selectedPackage.votes} voix (${formatFc(selectedPackage.price)}) du concours ACEL-RDC.`
      : "Bonjour, j’ai une question au sujet du concours ACEL-RDC.";
  const whatsappUrl = new URL(WHATSAPP);
  whatsappUrl.searchParams.set("text", supportMessage);

  const changeStage = (nextStage: Stage) => {
    setStage(nextStage);
    if (supportTarget && supportTarget.stage !== nextStage) {
      setSupportTarget({ ...supportTarget, stage: nextStage });
      setSelectedPackageVotes(null);
    }
  };

  const selectSupportTarget = (candidate: PublicCandidate, candidateStage: Stage) => {
    setSupportTarget({
      id: candidate.id,
      name: candidate.name,
      number: candidate.number,
      stage: candidateStage,
    });
    setSelectedPackageVotes(null);
    document.getElementById("voter")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!supabase || !data) return;
    let active = true;
    const paths = [...new Set(data.candidates.flatMap((candidate) =>
      candidate.status !== "eliminated" && candidate.photoPath ? [candidate.photoPath] : [],
    ))];
    void Promise.all(paths.map(async (path) => {
      const { data: signed, error: signedError } = await supabase!.storage.from("candidate-photos").createSignedUrl(path, 10 * 60);
      return { path, url: signed?.signedUrl, error: signedError?.message };
    })).then((items) => {
      if (!active) return;
      setPhotoUrls(Object.fromEntries(items.flatMap((item) => item.url ? [[item.path, item.url]] : [])));
      const failed = items.find((item) => item.error);
      setPhotoError(failed?.error ? `Certaines photos de candidats n’ont pas pu être chargées : ${failed.error}` : "");
    }).catch((reason: unknown) => {
      if (active) setPhotoError(reason instanceof Error ? `Chargement des photos impossible : ${reason.message}` : "Chargement des photos impossible.");
    });
    return () => { active = false; };
  }, [data]);

  const visibleCandidates = useMemo(() => (data?.candidates ?? [])
    .filter((candidate) => discipline === "all" || candidate.discipline === discipline), [data, discipline]);
  const published = data?.officialResults?.[stage];

  return (
    <>
      <section className="hero">
        <div className="hero-content">
          <div className="eyebrow"><Sparkles size={15} /> 2e édition · Président Jean Mbo</div>
          <h1>La parole qui <span>inspire</span> et transforme.</h1>
          <p>Concours d’éloquence, slam et poésie — une scène pour les idées, les talents et la jeunesse congolaise.</p>
          <div className="hero-actions">
            <a className="button button-gold" href="#candidats">Découvrir les candidats <ArrowRight size={17} /></a>
            <a className="button button-outline" href="#voter">Comment soutenir ?</a>
          </div>
        </div>
        <div className="hero-emblem">
          <div className="emblem-ring"><img src={LOGO_URL} alt="Emblème de l’ACEL-RDC" /></div>
          <span>Former et relever le potentiel de la jeunesse congolaise</span>
        </div>
        <div className="hero-glow" />
      </section>

      <section className="section competition-section" id="candidats">
        <div className="section-heading">
          <div>
            <span className="eyebrow muted">La compétition</span>
            <h2>Les voix à l’honneur</h2>
            <p>Éloquence et slam, deux disciplines. Des compteurs indépendants pour chaque étape.</p>
          </div>
          <button className="button button-quiet" onClick={onRefresh} disabled={!backendConfigured || loading}>
            <RefreshCw size={16} className={loading ? "spin" : ""} />
            {loading ? "Actualisation…" : "Actualiser"}
          </button>
        </div>

        <div className="controls-row">
          <div className="segmented" aria-label="Étape">
            {STAGES.map((item) => (
              <button key={item.id} className={stage === item.id ? "selected" : ""} onClick={() => changeStage(item.id)}>{item.label}</button>
            ))}
          </div>
          <div className="discipline-filter" aria-label="Discipline">
            <button className={discipline === "all" ? "selected" : ""} onClick={() => setDiscipline("all")}>Toutes</button>
            <button className={discipline === "eloquence" ? "selected" : ""} onClick={() => setDiscipline("eloquence")}>Éloquence</button>
            <button className={discipline === "slam" ? "selected" : ""} onClick={() => setDiscipline("slam")}>Slam</button>
          </div>
        </div>

        {!backendConfigured ? (
          <SetupNotice />
        ) : error && !data ? (
          <div className="notice notice-error"><CircleAlert size={18} /><span>{error}</span></div>
        ) : visibleCandidates.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon"><Users size={24} /></div>
            <h3>Aucun candidat publié pour le moment</h3>
            <p>Les profils apparaîtront ici après leur validation par l’équipe ACEL-RDC.</p>
            {error && <p className="inline-error">{error}</p>}
          </div>
        ) : (
          <>
            <div className="results-meta">
              <span><span className="live-dot" /> Données officielles</span>
              <span>Dernière mise à jour : {data?.lastUpdated ? formatDate(data.lastUpdated) : "—"}</span>
            </div>
            <CandidateGrid
              candidates={visibleCandidates}
              stage={stage}
              photos={photoUrls}
              focusId={focusId}
              official={published?.entries}
              clock={clock}
              roundCloseAt={data?.stages.find((item) => item.stage === stage)?.closesAt ?? null}
              onSupportCandidate={selectSupportTarget}
            />
            {photoError && <div className="notice notice-warn"><CircleAlert size={17} />{photoError}</div>}
            {error && <div className="notice notice-warn"><CircleAlert size={17} />{error}</div>}
            {published && <OfficialResults stage={stage} publication={published} />}
          </>
        )}
      </section>

      <section className="section support-section" id="voter">
        <div className="support-copy">
          <span className="eyebrow muted">Soutenir un talent</span>
          <h2>Votre soutien compte.<br /><span>Le geste est manuel.</span></h2>
          <p>Choisissez un forfait, payez vous-même via M-Pesa, puis envoyez votre preuve sur WhatsApp. Après vérification, l’administration attribue vos voix au candidat et à l’étape choisis.</p>
          {supportTarget && (
            <div className="support-candidate-note">
              <strong>Vous soutenez {supportTarget.number ? `${supportTarget.number} · ` : ""}{supportTarget.name}</strong>
              <span>{STAGES.find((item) => item.id === supportTarget.stage)?.label}</span>
            </div>
          )}
          <div className="payment-instructions">
            <div className="payment-badge"><span>M-Pesa RDC</span><strong>081 516 9891</strong><small>Titulaire : Jean Nkitabato</small></div>
            <div className="payment-badge whatsapp"><span>Preuve & questions</span><strong>098 656 6076</strong><small>WhatsApp de l’organisation</small></div>
          </div>
          {supportTarget && !selectedPackage ? (
            <button className="button button-dark" type="button" disabled>Choisissez d’abord un forfait</button>
          ) : (
            <a className="button button-dark" href={whatsappUrl.toString()} target="_blank" rel="noreferrer">
              {supportTarget ? "Envoyer la preuve sur WhatsApp" : "Contacter sur WhatsApp"} <ExternalLink size={16} />
            </a>
          )}
          <p className="small-note">Aucun paiement ni vote n’est traité automatiquement sur ce site. Ne transmettez jamais votre code PIN M-Pesa.</p>
        </div>
        <div className="package-panel">
          <div className="package-title"><Ticket size={18} /><strong>Forfaits de soutien</strong><span>par étape</span></div>
          <div className="package-list">
            {PRICE_PACKAGES.map((item) => (
              <button type="button" className={`package-row package-choice${selectedPackageVotes === item.votes ? " selected" : ""}`} key={item.votes} onClick={() => setSelectedPackageVotes(item.votes)}>
                <span><strong>{item.votes}</strong> {item.votes === 1 ? "voix" : "voix"}</span>
                <b>{formatFc(item.price)}</b>
              </button>
            ))}
          </div>
          {supportTarget && <small className="package-selection-note">{selectedPackage ? `Forfait choisi : ${selectedPackage.votes} voix · ${formatFc(selectedPackage.price)}.` : "Choisissez un forfait avant de contacter WhatsApp."}</small>}
          <div className="package-foot"><ShieldCheck size={16} /> Les compteurs ne changent qu’après validation administrative.</div>
        </div>
      </section>
    </>
  );
}

function CandidateGrid({
  candidates,
  stage,
  photos,
  focusId,
  official,
  clock,
  roundCloseAt,
  onSupportCandidate,
}: {
  candidates: PublicCandidate[];
  stage: Stage;
  photos: Record<string, string>;
  focusId: string | null;
  official?: OfficialEntry[];
  clock: number;
  roundCloseAt: string | null;
  onSupportCandidate: (candidate: PublicCandidate, stage: Stage) => void;
}) {
  const candidatesWithRank = useMemo(() => {
    const entries = candidates.map((candidate) => {
      const stats = candidate[stage];
      const final = official?.find((entry) => entry.candidateId === candidate.id);
      return {
        candidate,
        stats,
        official: final,
        points: final?.totalPoints ?? stats?.provisionalPoints ?? 0,
      };
    });
    const rank = rankByDiscipline(entries
      .filter(({ candidate }) => candidate.status !== "eliminated")
      .map(({ candidate, points }) => ({ id: candidate.id, discipline: candidate.discipline, points })));
    return entries.map((entry) => ({
      ...entry,
      rank: entry.official?.rank ?? rank.get(entry.candidate.id),
    }));
  }, [candidates, official, stage]);

  return (
    <div className="candidate-grid">
      {candidatesWithRank.map(({ candidate, stats, official: officialEntry, rank }) => (
        <CandidateCard
          key={candidate.id}
          candidate={candidate}
          stats={stats}
          imageUrl={candidate.photoPath ? photos[candidate.photoPath] : undefined}
          isFocused={candidate.id === focusId}
          rank={rank}
          officialEntry={officialEntry}
          stage={stage}
          now={clock}
          roundCloseAt={roundCloseAt}
          onSupportCandidate={onSupportCandidate}
        />
      ))}
    </div>
  );
}

function CandidateCard({
  candidate,
  stats,
  imageUrl,
  isFocused,
  rank,
  officialEntry,
  stage,
  now,
  roundCloseAt,
  onSupportCandidate,
}: {
  candidate: PublicCandidate;
  stats?: StageSummary;
  imageUrl?: string;
  isFocused: boolean;
  rank?: number;
  officialEntry?: OfficialEntry;
  stage: Stage;
  now: number;
  roundCloseAt: string | null;
  onSupportCandidate: (candidate: PublicCandidate, stage: Stage) => void;
}) {
  if (candidate.status === "eliminated") {
    return (
      <article className={isFocused ? "candidate-card eliminated-card focused" : "candidate-card eliminated-card"} id={`c-${candidate.id}`}>
        <div><h3>{candidate.name}</h3><span className="status-pill status-eliminated">Éliminé</span></div>
      </article>
    );
  }
  const statsSafe = stats ?? { votes: 0, tickets: 0, ...scoreSummary(0, 0) };
  const progress = Math.min(100, (statsSafe.provisionalPoints / 50) * 100);
  const performance = candidate.performances?.[stage];
  const performanceDeadline = performance ? Date.parse(performance) + 15 * 60_000 : NaN;
  const stageDeadline = roundCloseAt ? Date.parse(roundCloseAt) : NaN;
  const deadline = Number.isFinite(performanceDeadline) && Number.isFinite(stageDeadline)
    ? Math.min(performanceDeadline, stageDeadline)
    : NaN;
  const remaining = Number.isFinite(deadline) ? Math.max(0, deadline - now) : null;
  const shareUrl = candidatePublicUrl(candidate.id);

  return (
    <article className={isFocused ? "candidate-card focused" : "candidate-card"} id={`c-${candidate.id}`}>
      <div className="candidate-card-top">
        <div className="candidate-photo">
          {imageUrl ? <img src={imageUrl} alt={`Portrait de ${candidate.name}`} /> : <span>{candidate.name.slice(0, 1).toLocaleUpperCase("fr")}</span>}
        </div>
        <div className="candidate-heading">
          <span className="candidate-number">{candidate.number ?? "Candidat"}</span>
          <h3>{candidate.name}</h3>
          <span className={`discipline-tag ${candidate.discipline}`}>{candidate.discipline === "slam" ? "Slam" : "Éloquence"}</span>
        </div>
        <div className="candidate-rank"><Trophy size={15} />{rank ? `#${rank}` : "—"}</div>
      </div>
      {candidate.bio && <p className="candidate-bio">{candidate.bio}</p>}
      <div className="candidate-votes">
        <div className="candidate-score-breakdown">
          <div><small>Voix · /20</small><strong>{statsSafe.votePoints.toFixed(2)} pts</strong></div>
          <div><small>Billets · /30</small><strong>{statsSafe.ticketPoints.toFixed(2)} pts</strong></div>
        </div>
        <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
        <div className="metric-sub"><span>Progression générale</span><strong>{statsSafe.provisionalPoints.toFixed(2)} / 50 pts</strong></div>
      </div>
      <div className="candidate-points">
        <div><small>Jury · /50</small><strong>{officialEntry?.juryPoints !== null && officialEntry?.juryPoints !== undefined ? `${officialEntry.juryPoints.toFixed(2)} pts` : "En attente"}</strong></div>
        {officialEntry && <div className="official-points"><small>Total officiel · /100</small><strong>{officialEntry.totalPoints.toFixed(2)} pts</strong></div>}
      </div>
      {remaining !== null && <div className="countdown"><Clock3 size={14} />{remaining ? `Fin des voix dans ${formatRemaining(remaining)}` : "Période de vote terminée"}</div>}
      <button className="button button-gold candidate-vote-cta" onClick={() => onSupportCandidate(candidate, stage)}>
        <Vote size={15} /> Voter pour ce candidat
      </button>
      <div className="candidate-card-bottom">
        <span className={`status-pill status-${candidate.status}`}>{statusLabels[candidate.status]}</span>
        <details className="share-details">
          <summary>Partager <ArrowRight size={14} /></summary>
          <div className="share-popover">
            <QRCodeSVG value={shareUrl.toString()} size={108} bgColor="#ffffff" fgColor="#10172b" />
            <a href={shareUrl.toString()} target="_blank" rel="noreferrer">Ouvrir le profil <ExternalLink size={12} /></a>
          </div>
        </details>
      </div>
    </article>
  );
}

function OfficialResults({ stage, publication }: { stage: Stage; publication: NonNullable<PublicData["officialResults"][Stage]> }) {
  return (
    <div className="official-panel">
      <div className="official-heading"><Trophy size={19} /><div><h3>Résultats officiels publiés</h3><p>{stageLabel(stage)} · Version {publication.version} · {formatDate(publication.publishedAt)}</p></div></div>
      <div className="official-table-wrap">
        <table className="official-table">
          <thead><tr><th>Rang</th><th>Candidat</th><th>Discipline</th><th>Votes</th><th>Billets</th><th>Jury</th><th>Total /100</th></tr></thead>
          <tbody>{publication.entries.map((entry) => (
            <tr key={entry.candidateId}>
              <td><span className="rank-medal">{entry.rank}</span></td><td>{entry.name}</td>
              <td>{entry.discipline === "slam" ? "Slam" : "Éloquence"}</td>
              <td>{new Intl.NumberFormat("fr-FR").format(entry.votes)}</td>
              <td>{new Intl.NumberFormat("fr-FR").format(entry.tickets)}</td>
              <td>{entry.juryPoints ?? "—"}</td><td><strong>{entry.totalPoints.toFixed(2)}</strong></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function SetupNotice() {
  return (
    <div className="setup-notice">
      <div className="setup-icon"><ShieldCheck size={23} /></div>
      <div>
        <strong>La plateforme est prête à être raccordée.</strong>
        <p>Les résultats et candidatures réels s’afficheront après la configuration du projet Supabase. Aucun candidat ni vote fictif n’est affiché ici.</p>
        <span>Consultez le guide de mise en service fourni dans le dépôt.</span>
      </div>
    </div>
  );
}

function CandidatePortal() {
  const [sessionUser, setSessionUser] = useState<{ id: string; email?: string } | null>(null);
  const [profile, setProfile] = useState<CandidatePortalProfile | null>(null);
  const [formMode, setFormMode] = useState<"register" | "login">("register");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setSessionUser(data.session?.user ? { id: data.session.user.id, email: data.session.user.email } : null);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      setSessionUser(session?.user ? { id: session.user.id, email: session.user.email } : null);
      setProfile(null);
    });
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!supabase || !sessionUser) return;
    setRefreshing(true);
    setError("");
    try {
      const { data, error: resultError } = await supabase.rpc("candidate_portal_status");
      if (resultError) {
        setError(`Impossible d’actualiser le profil : ${resultError.message}`);
        return;
      }
      setProfile(data as CandidatePortalProfile | null);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Impossible d’actualiser le profil.");
    } finally {
      setRefreshing(false);
    }
  }, [sessionUser]);

  useEffect(() => {
    if (sessionUser) void refreshProfile();
  }, [refreshProfile, sessionUser]);

  const submitAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    if (formMode === "register") {
      const { data, error: resultError } = await supabase.auth.signUp({ email, password });
      if (resultError) setError(`Création du compte impossible : ${resultError.message}`);
      else if (data.session) {
        setSessionUser({ id: data.user!.id, email: data.user!.email });
        setMessage("Compte créé. Connectez-vous pour compléter le profil candidat.");
        setFormMode("login");
      } else {
        setMessage("Compte créé. Vérifiez votre courriel, puis revenez ici pour vous connecter et compléter votre profil.");
        setFormMode("login");
      }
    } else {
      const { data, error: resultError } = await supabase.auth.signInWithPassword({ email, password });
      if (resultError) setError(`Connexion impossible : ${resultError.message}`);
      else if (data.user) setSessionUser({ id: data.user.id, email: data.user.email });
    }
    setBusy(false);
  };

  const submitProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !sessionUser) return;
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const { data, error: createError } = await supabase.rpc("register_candidate", {
        p_full_name: String(form.get("fullName") ?? "").trim(),
        p_discipline: String(form.get("discipline") ?? ""),
        p_bio: String(form.get("bio") ?? "").trim(),
        p_phone: String(form.get("phone") ?? "").trim(),
        p_requested_candidate_number: String(form.get("requestedNumber") ?? "").trim() || null,
      });
      if (createError) throw createError;
      const candidateId = data as string;
      let photoWarning = "";
      if (photo) {
        try {
          const compressed = await compressProfilePhoto(photo);
          const body = new FormData();
          body.set("photo", compressed, "profil.jpg");
          const { error: photoError } = await supabase.functions.invoke("process-candidate-photo", { body });
          if (photoError) throw photoError;
        } catch (reason) {
          photoWarning = reason instanceof Error ? ` La photo n’a pas pu être ajoutée : ${reason.message}` : " La photo n’a pas pu être ajoutée.";
        }
      }
      setProfile({
        id: candidateId,
        name: String(form.get("fullName") ?? ""),
        number: null,
        requestedNumber: String(form.get("requestedNumber") ?? "").trim() || null,
        discipline: String(form.get("discipline") ?? "") as Discipline,
        bio: String(form.get("bio") ?? "").trim(),
        phone: String(form.get("phone") ?? "").trim(),
        photoPath: null,
        status: "pending",
      });
      setMessage(`Candidature envoyée. Elle sera visible publiquement après validation par l’administration.${photoWarning}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La candidature n’a pas pu être enregistrée.");
    } finally {
      setBusy(false);
    }
  };

  const updateProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !sessionUser || !profile) return;
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const { error: updateError } = await supabase.rpc("candidate_update_profile", {
        p_full_name: String(form.get("fullName") ?? "").trim(),
        p_bio: String(form.get("bio") ?? "").trim(),
        p_phone: String(form.get("phone") ?? "").trim(),
      });
      if (updateError) throw updateError;

      let photoWarning = "";
      if (photo) {
        try {
          const compressed = await compressProfilePhoto(photo);
          const body = new FormData();
          body.set("photo", compressed, "profil.jpg");
          const { error: photoError } = await supabase.functions.invoke("process-candidate-photo", { body });
          if (photoError) throw photoError;
        } catch (reason) {
          photoWarning = reason instanceof Error ? ` Les autres informations sont enregistrées, mais la photo n’a pas pu être mise à jour : ${reason.message}` : " Les autres informations sont enregistrées, mais la photo n’a pas pu être mise à jour.";
        }
      }

      setMessage(`Profil mis à jour.${photoWarning}`);
      setPhoto(null);
      setEditingProfile(false);
      await refreshProfile();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La mise à jour du profil a échoué.");
    } finally {
      setBusy(false);
    }
  };

  if (!backendConfigured) {
    return <section className="section portal-section"><PageIntro eyebrow="Espace candidat" title="Votre voix a sa place." description="Créez un compte pour déposer votre candidature et suivre sa validation." /><SetupNotice /></section>;
  }

  return (
    <section className="section portal-section">
      <PageIntro eyebrow="Espace candidat" title="Votre voix a sa place." description="Créez votre compte, puis soumettez votre profil pour validation par l’équipe." />
      {message && <div className="notice notice-success"><Check size={18} />{message}</div>}
      {error && <div className="notice notice-error"><CircleAlert size={18} />{error}</div>}
      {sessionUser && profile ? (
        <div className="portal-card profile-status">
          <div className="status-mark"><Check size={20} /></div>
          <span className={`status-pill status-${profile.status}`}>{statusLabels[profile.status]}</span>
          <h3>{profile.name}</h3>
          {profile.number && <p>Numéro officiel : <strong>{profile.number}</strong></p>}
          {profile.requestedNumber && <p>Numéro proposé : <strong>{profile.requestedNumber}</strong> · à vérifier par l’administration</p>}
          <p>{candidateStatusGuidance[profile.status]}</p>
          <button className="button button-quiet" onClick={() => void refreshProfile()} disabled={refreshing}>
            <RefreshCw size={15} className={refreshing ? "spin" : ""} /> {refreshing ? "Actualisation…" : "Actualiser mon espace"}
          </button>
          {["approved", "competing", "finalist", "eliminated"].includes(profile.status) && (
            <a className="button button-outline-dark" href={candidatePublicUrl(profile.id).toString()} target="_blank" rel="noopener noreferrer">
              {profile.status === "eliminated" ? "Voir mon statut public" : "Voir mon profil public"} <ArrowRight size={15} />
            </a>
          )}
          {editingProfile ? (
            <form className="form-grid candidate-edit-form" onSubmit={(event) => void updateProfile(event)}>
              <label className="full-span">Nom affiché<input required name="fullName" minLength={2} maxLength={120} defaultValue={profile.name} /></label>
              <label className="full-span">Courte biographie<textarea name="bio" maxLength={500} rows={4} defaultValue={profile.bio} /></label>
              <label className="full-span">Téléphone privé<input required name="phone" type="tel" minLength={6} maxLength={32} defaultValue={profile.phone} /></label>
              <label className="full-span">Photo de profil<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} /><small>La photo est vérifiée et recompressée côté serveur.</small></label>
              <small className="full-span">Le numéro ACEL et la discipline sont contrôlés par l’administration. Une proposition de numéro ne devient officielle qu’après vérification.</small>
              <button className="button button-gold full-span" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer mes modifications"}</button>
              <button className="button button-quiet full-span" type="button" disabled={busy} onClick={() => { setEditingProfile(false); setPhoto(null); }}>Annuler</button>
            </form>
          ) : profile.status !== "disabled" ? (
            <button className="button button-quiet" onClick={() => setEditingProfile(true)}>Modifier mon profil</button>
          ) : null}
          <button className="button button-quiet" onClick={async () => { await supabase?.auth.signOut(); setProfile(null); }}>Se déconnecter <LogOut size={15} /></button>
        </div>
      ) : sessionUser ? (
        <div className="portal-card">
          <div className="portal-card-heading"><Users size={19} /><div><h3>Votre profil candidat</h3><p>Les champs publics peuvent être vus après validation. Courriel et téléphone restent privés.</p></div></div>
          <form className="form-grid" onSubmit={(event) => void submitProfile(event)}>
            <label>Nom complet<input required name="fullName" minLength={2} maxLength={120} autoComplete="name" /></label>
            <label>Discipline<select name="discipline" defaultValue="eloquence"><option value="eloquence">Éloquence</option><option value="slam">Slam</option></select></label>
            <label className="full-span">Courte biographie<textarea name="bio" maxLength={500} rows={4} placeholder="Présentez votre démarche en quelques phrases." /></label>
            <label>Téléphone privé<input required name="phone" type="tel" maxLength={32} autoComplete="tel" /></label>
            <label>Photo de profil<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} /><small>JPG, PNG ou WebP · jusqu’à 10 Mo; validation et recompression côté serveur</small></label>
            <label className="full-span">Numéro public souhaité (facultatif)<input name="requestedNumber" maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._/-]{0,31}" placeholder="Ex. ACEL-25" /><small>Un numéro officiel est confirmé par l’administration; elle peut retenir votre proposition ou la modifier.</small></label>
            <button className="button button-gold full-span" disabled={busy}>{busy ? "Envoi…" : "Soumettre ma candidature"} <ArrowRight size={16} /></button>
          </form>
          <button className="link-button" onClick={async () => { await supabase?.auth.signOut(); setSessionUser(null); }}>Se déconnecter</button>
        </div>
      ) : (
        <div className="portal-card">
          <div className="segmented portal-tabs">
            <button className={formMode === "register" ? "selected" : ""} onClick={() => setFormMode("register")}>Créer un compte</button>
            <button className={formMode === "login" ? "selected" : ""} onClick={() => setFormMode("login")}>J’ai déjà un compte</button>
          </div>
          <form className="form-grid account-form" onSubmit={(event) => void submitAccount(event)}>
            <label className="full-span">Courriel<input name="email" type="email" required autoComplete="email" /></label>
            <label className="full-span">Mot de passe<input name="password" type="password" minLength={10} required autoComplete={formMode === "register" ? "new-password" : "current-password"} /><small>10 caractères minimum</small></label>
            <button className="button button-gold full-span" disabled={busy}>{busy ? "Veuillez patienter…" : formMode === "register" ? "Créer mon compte" : "Se connecter"} <ArrowRight size={16} /></button>
          </form>
          <p className="small-note">Le compte ne publie pas automatiquement une candidature. L’administration examine et valide chaque profil.</p>
        </div>
      )}
    </section>
  );
}

type AdminCandidate = {
  id: string;
  number: string | null;
  requestedNumber: string | null;
  name: string;
  discipline: Discipline;
  bio: string;
  phone: string;
  email: string;
  photoPath: string | null;
  status: CandidateStatus;
  createdAt: string;
  semifinal: StageSummary;
  final: StageSummary;
  jurySemifinal: number | null;
  juryFinal: number | null;
  performanceSemifinal: string | null;
  performanceFinal: string | null;
};

type AuditEntry = {
  id: number;
  admin_user_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before_value: Record<string, unknown> | null;
  after_value: Record<string, unknown> | null;
  reason: string;
  created_at: string;
};

type LedgerEntry = {
  id: number;
  candidateNumber: string | null;
  candidateName: string;
  stage: Stage;
  kind: "votes" | "tickets";
  delta: number;
  before: number;
  after: number;
  paymentReference: string | null;
  reason: string;
  adminUserId: string;
  createdAt: string;
};

type RoundSetting = { stage: Stage; opensAt: string | null; closesAt: string | null; timezone: string };
type AdminTab = "overview" | "candidates" | "scores" | "planning" | "jury" | "results" | "history";

function AdminWorkspace() {
  const [userEmail, setUserEmail] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<AdminTab>("overview");
  const [candidates, setCandidates] = useState<AdminCandidate[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [rounds, setRounds] = useState<RoundSetting[]>([]);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");

  const reload = useCallback(async () => {
    if (!supabase) return;
    setBusy(true);
    setFailure("");
    const [candidateResult, auditResult, ledgerResult, roundResult] = await Promise.all([
      supabase.rpc("admin_list_candidates"),
      supabase.rpc("admin_get_audit_log"),
      supabase.rpc("admin_get_score_ledger"),
      supabase.rpc("admin_get_round_settings"),
    ]);
    setBusy(false);
    const errorResult = [candidateResult, auditResult, ledgerResult, roundResult].find((item) => item.error)?.error;
    if (errorResult) {
      setAuthorized(false);
      setFailure(errorResult.message);
      return;
    }
    setCandidates((candidateResult.data ?? []) as AdminCandidate[]);
    setAudit((auditResult.data ?? []) as AuditEntry[]);
    setLedger((ledgerResult.data ?? []) as LedgerEntry[]);
    setRounds((roundResult.data ?? []) as RoundSetting[]);
    setAuthorized(true);
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!active || !data.session) return;
      setUserEmail(data.session.user.email ?? "");
      void reload();
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      setUserEmail(session?.user.email ?? "");
      setAuthorized(false);
      if (session) void reload();
    });
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, [reload]);

  const login = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setLoginError("");
    const fields = new FormData(event.currentTarget);
    const { data, error } = await supabase.auth.signInWithPassword({
      email: String(fields.get("email") ?? "").trim(),
      password: String(fields.get("password") ?? ""),
    });
    setBusy(false);
    if (error) setLoginError(`Connexion refusée : ${error.message}`);
    else if (data.user) {
      setUserEmail(data.user.email ?? "");
      setNotice("");
      await reload();
    }
  };

  const signOut = async () => {
    await supabase?.auth.signOut();
    setAuthorized(false);
    setUserEmail("");
  };

  if (!backendConfigured) {
    return <section className="section portal-section"><PageIntro eyebrow="Administration sécurisée" title="Piloter la compétition." description="Connectez le backend Supabase et configurez le compte administrateur avant toute utilisation réelle." /><SetupNotice /></section>;
  }

  if (!userEmail || !authorized) {
    return (
      <section className="section portal-section admin-login-section">
        <PageIntro eyebrow="Administration sécurisée" title="Espace de gestion." description="Accès réservé au compte administrateur autorisé dans Supabase." />
        <div className="portal-card admin-login-card">
          <div className="admin-lock"><ShieldCheck size={22} /></div>
          <form className="form-grid" onSubmit={(event) => void login(event)}>
            <label className="full-span">Courriel<input type="email" name="email" autoComplete="username" required /></label>
            <label className="full-span">Mot de passe<input type="password" name="password" autoComplete="current-password" required /></label>
            {loginError && <p className="inline-error full-span">{loginError}</p>}
            {failure && <p className="inline-error full-span">{failure.includes("admin_required") ? "Ce compte ne dispose pas du rôle administrateur." : failure}</p>}
            <button className="button button-gold full-span" disabled={busy}>{busy ? "Vérification…" : "Se connecter"} <ShieldCheck size={16} /></button>
          </form>
          <p className="small-note">Le contrôle d’accès est appliqué par Supabase (Auth, RLS et RPC), pas seulement par cette interface.</p>
        </div>
      </section>
    );
  }

  const tabs: { id: AdminTab; label: string; icon: typeof Users }[] = [
    { id: "overview", label: "Vue d’ensemble", icon: Sparkles },
    { id: "candidates", label: "Candidats", icon: Users },
    { id: "scores", label: "Voix & billets", icon: Vote },
    { id: "planning", label: "Calendrier", icon: CalendarDays },
    { id: "jury", label: "Jury & égalités", icon: Trophy },
    { id: "results", label: "Publications", icon: ShieldCheck },
    { id: "history", label: "Historique", icon: Clock3 },
  ];

  return (
    <section className="section admin-section">
      <div className="admin-topline">
        <PageIntro eyebrow="Administration" title="Piloter la compétition." description="Gestion des profils, des compteurs, du calendrier et des résultats officiels." />
        <div className="admin-tools">
          <span className="admin-identity"><ShieldCheck size={15} />{userEmail}</span>
          <button className="button button-quiet" onClick={() => void reload()} disabled={busy}><RefreshCw size={15} className={busy ? "spin" : ""} /> Actualiser</button>
          <button className="icon-button" aria-label="Se déconnecter" onClick={() => void signOut()}><LogOut size={17} /></button>
        </div>
      </div>
      {notice && <div className="notice notice-success"><Check size={17} />{notice}<button className="dismiss-notice" onClick={() => setNotice("")} aria-label="Fermer"><X size={15} /></button></div>}
      {failure && <div className="notice notice-error"><CircleAlert size={17} />{failure}</div>}
      <div className="admin-layout">
        <aside className="admin-sidebar">
          <div className="sidebar-label">Gestion</div>
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} className={tab === id ? "admin-tab active" : "admin-tab"} onClick={() => setTab(id)}><Icon size={17} />{label}</button>
          ))}
        </aside>
        <div className="admin-content">
          {tab === "overview" && <AdminOverview candidates={candidates} ledger={ledger} rounds={rounds} onOpen={setTab} />}
          {tab === "candidates" && <AdminCandidates candidates={candidates} setNotice={setNotice} setFailure={setFailure} onReload={reload} />}
          {tab === "scores" && <AdminScores candidates={candidates} ledger={ledger} rounds={rounds} setNotice={setNotice} setFailure={setFailure} onReload={reload} onOpenPlanning={() => setTab("planning")} />}
          {tab === "planning" && <AdminPlanning candidates={candidates} rounds={rounds} setNotice={setNotice} setFailure={setFailure} onReload={reload} />}
          {tab === "jury" && <AdminJury candidates={candidates} setNotice={setNotice} setFailure={setFailure} onReload={reload} />}
          {tab === "results" && <AdminResults candidates={candidates} setNotice={setNotice} setFailure={setFailure} onReload={reload} />}
          {tab === "history" && <AdminHistory candidates={candidates} audit={audit} ledger={ledger} setNotice={setNotice} setFailure={setFailure} />}
        </div>
      </div>
    </section>
  );
}

function AdminOverview({
  candidates,
  ledger,
  rounds,
  onOpen,
}: {
  candidates: AdminCandidate[];
  ledger: LedgerEntry[];
  rounds: RoundSetting[];
  onOpen: (tab: AdminTab) => void;
}) {
  const pending = candidates.filter((candidate) => candidate.status === "pending").length;
  const totalVotes = candidates.reduce((sum, candidate) => sum + candidate.semifinal.votes + candidate.final.votes, 0);
  const totalTickets = candidates.reduce((sum, candidate) => sum + candidate.semifinal.tickets + candidate.final.tickets, 0);
  const hourlyHistory = buildHourlyScoreHistory(ledger);
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Vue d’ensemble</h2><p>Indicateurs réels et état de configuration.</p></div><span className="admin-live"><span className="live-dot" /> Connecté</span></div>
      <div className="stat-grid">
        <StatCard label="Candidatures" value={candidates.length} icon={<Users size={18} />} />
        <StatCard label="À valider" value={pending} icon={<Clock3 size={18} />} accent={pending > 0} />
        <StatCard label="Voix attribuées" value={new Intl.NumberFormat("fr-FR").format(totalVotes)} icon={<Vote size={18} />} />
        <StatCard label="Billets attribués" value={new Intl.NumberFormat("fr-FR").format(totalTickets)} icon={<Ticket size={18} />} />
      </div>
      <div className="overview-grid">
        <div className="admin-panel">
          <div className="panel-title"><CalendarDays size={17} /><h3>Étapes & calendrier</h3></div>
          {rounds.map((round) => (
            <div className="round-row" key={round.stage}><strong>{stageLabel(round.stage)}</strong><span>{round.opensAt && round.closesAt ? `${formatDate(round.opensAt, round.timezone)} — ${formatDate(round.closesAt, round.timezone)}` : "Dates à configurer"}</span></div>
          ))}
          <button className="link-button" onClick={() => onOpen("planning")}>Gérer le calendrier <ArrowRight size={14} /></button>
        </div>
        <div className="admin-panel">
          <div className="panel-title"><Clock3 size={17} /><h3>Dernières opérations</h3></div>
          {ledger.slice(0, 4).length ? ledger.slice(0, 4).map((entry) => (
            <div className="activity-row" key={entry.id}><span className={entry.delta > 0 ? "delta positive" : "delta negative"}>{entry.delta > 0 ? "+" : ""}{entry.delta}</span><div><strong>{entry.candidateName}</strong><small>{entry.kind === "votes" ? "Voix" : "Billets"} · {stageLabel(entry.stage)}</small></div></div>
          )) : <p className="muted-copy">Aucune attribution enregistrée.</p>}
          <button className="link-button" onClick={() => onOpen("history")}>Consulter l’historique complet <ArrowRight size={14} /></button>
        </div>
      </div>
      <div className="overview-charts-heading"><h3>Évolution horaire des compteurs</h3><span>24 dernières heures · demi-finale et finale réunies</span></div>
      <div className="overview-charts">
        <ScoreHistoryChart points={hourlyHistory} kind="votes" title="Voix attribuées" />
        <ScoreHistoryChart points={hourlyHistory} kind="tickets" title="Billets attribués" />
      </div>
      <div className="admin-reminder"><ShieldCheck size={18} /><span>Les preuves de paiement sont vérifiées hors plateforme. Ne téléversez jamais de reçu ici.</span></div>
    </div>
  );
}

function ScoreHistoryChart({
  points,
  kind,
  title,
}: {
  points: ReturnType<typeof buildHourlyScoreHistory>;
  kind: "votes" | "tickets";
  title: string;
}) {
  const values = points.map((point) => point[kind]);
  const maximum = Math.max(1, ...values);
  const x = (index: number) => 48 + index * (596 / Math.max(1, points.length - 1));
  const y = (value: number) => 108 - (value / maximum) * 86;
  const line = points.map((point, index) => `${x(index)},${y(point[kind])}`).join(" ");
  const tickIndexes = [0, 6, 12, 18, points.length - 1].filter((index, position, all) => all.indexOf(index) === position);
  const formatter = new Intl.NumberFormat("fr-FR");
  return (
    <div className="history-chart-card">
      <div className="history-chart-heading"><span>{title}</span><strong>{formatter.format(values.at(-1) ?? 0)}</strong></div>
      <svg className="history-chart" viewBox="0 0 660 140" role="img" aria-label={`Historique horaire des ${kind === "votes" ? "voix" : "billets"} sur les dernières 24 heures`}>
        <title>{title} — cumul horaire des dernières 24 heures</title>
        {[0, 0.5, 1].map((fraction) => {
          const gridY = 108 - fraction * 86;
          return <g key={fraction}><line x1="44" x2="648" y1={gridY} y2={gridY} className="history-chart-gridline" /><text x="38" y={gridY - 3} textAnchor="end" className="history-chart-y-label">{formatter.format(Math.round(maximum * fraction))}</text></g>;
        })}
        <polyline points={line} className={`history-chart-line ${kind}`} />
        {points.map((point, index) => <circle key={point.hour} cx={x(index)} cy={y(point[kind])} r={index === points.length - 1 ? 3.5 : 1.5} className={`history-chart-point ${kind}`} />)}
      </svg>
      <div className="history-chart-ticks">{tickIndexes.map((index) => <span key={points[index].hour}>{new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(points[index].hour)}</span>)}</div>
    </div>
  );
}

function AdminCandidates({
  candidates,
  setNotice,
  setFailure,
  onReload,
}: {
  candidates: AdminCandidate[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
  onReload: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<CandidateStatus | "all">("all");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [selectedStatuses, setSelectedStatuses] = useState<Record<string, CandidateStatus>>({});
  const [savingCandidateId, setSavingCandidateId] = useState<string | null>(null);
  const [candidateNumbers, setCandidateNumbers] = useState<Record<string, string>>({});
  const [numberReasons, setNumberReasons] = useState<Record<string, string>>({});
  const [savingNumberId, setSavingNumberId] = useState<string | null>(null);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [photoFailure, setPhotoFailure] = useState("");
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    const paths = [...new Set(candidates.flatMap((candidate) => candidate.photoPath ? [candidate.photoPath] : []))];
    void Promise.all(paths.map(async (path) => {
      const { data, error } = await supabase!.storage.from("candidate-photos").createSignedUrl(path, 10 * 60);
      return { path, url: data?.signedUrl, error: error?.message };
    })).then((items) => {
      if (!active) return;
      setPhotoUrls(Object.fromEntries(items.flatMap((item) => item.url ? [[item.path, item.url]] : [])));
      const failed = items.find((item) => item.error);
      setPhotoFailure(failed?.error ? `Certaines photos sont indisponibles : ${failed.error}` : "");
    }).catch((reason: unknown) => {
      if (active) setPhotoFailure(reason instanceof Error ? `Chargement des photos impossible : ${reason.message}` : "Chargement des photos impossible.");
    });
    return () => { active = false; };
  }, [candidates]);
  const filtered = candidates.filter((candidate) => filter === "all" || candidate.status === filter);
  const saveCandidateNumber = async (candidate: AdminCandidate) => {
    if (!supabase) return;
    setFailure("");
    setSavingNumberId(candidate.id);
    try {
      const { data, error } = await supabase.rpc("admin_set_candidate_number", {
        p_candidate_id: candidate.id,
        p_candidate_number: candidateNumbers[candidate.id] ?? candidate.requestedNumber ?? candidate.number ?? "",
        p_reason: numberReasons[candidate.id] ?? "",
      });
      if (error) {
        const messages: Record<string, string> = {
          invalid_candidate_number_or_reason: "Entrez un numéro valide et un motif d’au moins 5 caractères.",
          candidate_number_in_use: "Ce numéro est déjà attribué à un autre candidat.",
          admin_required: "Ce compte ne possède pas le rôle administrateur dans Supabase.",
          candidate_not_found: "Cette candidature est introuvable. Actualisez la liste.",
        };
        setFailure(messages[error.message] ?? error.message);
        return;
      }
      setCandidateNumbers((current) => ({ ...current, [candidate.id]: String(data ?? "") }));
      setNumberReasons((current) => ({ ...current, [candidate.id]: "" }));
      setNotice(`${candidate.name} : numéro officiel enregistré${data ? ` (${data})` : ""}.`);
      await onReload();
    } catch (reason: unknown) {
      setFailure(reason instanceof Error ? reason.message : "Impossible d’enregistrer le numéro.");
    } finally {
      setSavingNumberId(null);
    }
  };
  const changeStatus = async (candidate: AdminCandidate, status: CandidateStatus) => {
    if (!supabase) return;
    setFailure("");
    setSavingCandidateId(candidate.id);
    try {
      const { data, error } = await supabase.rpc("admin_set_candidate_status", {
        p_candidate_id: candidate.id,
        p_status: status,
        p_reason: reasons[candidate.id] ?? "",
      });
      if (error) {
        const messages: Record<string, string> = {
          invalid_status_or_reason: "Saisissez un motif de 5 à 500 caractères avant de valider.",
          admin_required: "Ce compte ne possède pas le rôle administrateur dans Supabase.",
          candidate_not_found: "Cette candidature est introuvable. Actualisez la liste.",
        };
        setFailure(messages[error.message] ?? error.message);
        return;
      }
      setSelectedStatuses((current) => ({ ...current, [candidate.id]: status }));
      setReasons((current) => ({ ...current, [candidate.id]: "" }));
      setNotice(`${candidate.name} : statut « ${statusLabels[status]} » enregistré.${data ? ` Numéro : ${data}` : ""}`);
      await onReload();
    } catch (reason: unknown) {
      setFailure(reason instanceof Error ? reason.message : "Impossible d’enregistrer le statut.");
    } finally {
      setSavingCandidateId(null);
    }
  };
  return (
    <div className="admin-pane">
      {photoFailure && <div className="notice notice-warn"><CircleAlert size={17} />{photoFailure}</div>}
      <div className="pane-heading"><div><h2>Candidats</h2><p>Vérifiez les numéros proposés; seul l’admin peut attribuer ou modifier le numéro ACEL officiel.</p></div>
        <select className="compact-select" value={filter} onChange={(event) => setFilter(event.target.value as CandidateStatus | "all")} aria-label="Filtrer par statut">
          <option value="all">Tous les statuts</option>{Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>Candidat</th><th>Contact privé</th><th>Reçu le</th><th>Statut / action</th></tr></thead>
          <tbody>{filtered.map((candidate) => (
            <tr key={candidate.id}>
              <td><div className="admin-candidate-identity">
                {candidate.photoPath && photoUrls[candidate.photoPath] ? <img src={photoUrls[candidate.photoPath]} alt="" /> : <span>{candidate.name.slice(0, 1)}</span>}
                <div><strong>{candidate.name}</strong><small>{candidate.number ?? "Numéro non attribué"} · {candidate.discipline === "slam" ? "Slam" : "Éloquence"}</small></div>
              </div></td>
              <td>{candidate.email}<small>{candidate.phone}</small></td>
              <td>{formatDate(candidate.createdAt)}</td>
              <td>
                <small>Numéro officiel : {candidate.number ?? "à attribuer"}</small>
                {candidate.requestedNumber && <small>Proposé : {candidate.requestedNumber}</small>}
                <input className="reason-input" placeholder="Numéro officiel" maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._/-]{0,31}" value={candidateNumbers[candidate.id] ?? candidate.number ?? candidate.requestedNumber ?? ""} onChange={(event) => setCandidateNumbers({ ...candidateNumbers, [candidate.id]: event.target.value })} />
                <input className="reason-input" placeholder="Motif du numéro (min. 5 caractères)" value={numberReasons[candidate.id] ?? ""} maxLength={500} onChange={(event) => setNumberReasons({ ...numberReasons, [candidate.id]: event.target.value })} />
                <button className="button button-quiet candidate-status-action" disabled={!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/.test(candidateNumbers[candidate.id] ?? candidate.number ?? candidate.requestedNumber ?? "") || (numberReasons[candidate.id] ?? "").trim().length < 5 || savingNumberId === candidate.id} onClick={() => void saveCandidateNumber(candidate)}>
                  {savingNumberId === candidate.id ? "Enregistrement…" : "Enregistrer le numéro"}
                </button>
                <span className={`status-pill status-${candidate.status}`}>{statusLabels[candidate.status]}</span>
                <input className="reason-input" placeholder="Motif obligatoire" value={reasons[candidate.id] ?? ""} maxLength={500} onChange={(event) => setReasons({ ...reasons, [candidate.id]: event.target.value })} />
                <small className="reason-hint">Motif de 5 à 500 caractères requis.</small>
                <select className="compact-select" value={selectedStatuses[candidate.id] ?? candidate.status} onChange={(event) => setSelectedStatuses({ ...selectedStatuses, [candidate.id]: event.target.value as CandidateStatus })}>
                  {Object.entries(statusLabels).filter(([id]) => id !== "pending").map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <button className="button button-gold candidate-status-action" disabled={selectedStatuses[candidate.id] === undefined || selectedStatuses[candidate.id] === candidate.status || (reasons[candidate.id] ?? "").trim().length < 5 || savingCandidateId === candidate.id} onClick={() => void changeStatus(candidate, selectedStatuses[candidate.id] ?? candidate.status)}>
                  {savingCandidateId === candidate.id ? "Enregistrement…" : selectedStatuses[candidate.id] === "approved" ? "Valider le candidat" : "Enregistrer le statut"}
                </button>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!filtered.length && <div className="empty-inline">Aucun candidat pour ce filtre.</div>}
      </div>
    </div>
  );
}

function AdminScores({
  candidates,
  ledger,
  rounds,
  setNotice,
  setFailure,
  onReload,
  onOpenPlanning,
}: {
  candidates: AdminCandidate[];
  ledger: LedgerEntry[];
  rounds: RoundSetting[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
  onReload: () => Promise<void>;
  onOpenPlanning: () => void;
}) {
  const [stage, setStage] = useState<Stage>("semifinal");
  const [kind, setKind] = useState<"votes" | "tickets">("votes");
  const [candidateId, setCandidateId] = useState("");
  const [delta, setDelta] = useState("");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [closedCorrection, setClosedCorrection] = useState(false);
  const selectedCandidate = candidates.find((candidate) => candidate.id === candidateId);
  const round = rounds.find((item) => item.stage === stage);
  const performanceAt = selectedCandidate
    ? stage === "semifinal" ? selectedCandidate.performanceSemifinal : selectedCandidate.performanceFinal
    : null;
  const voteBlockReason = kind !== "votes" || !selectedCandidate
    ? ""
    : !round?.opensAt || !round.closesAt
      ? `Aucune période n’est configurée pour la ${stageLabel(stage).toLowerCase()}.`
      : !performanceAt
        ? `Aucune prestation n’est planifiée pour ${selectedCandidate.name} à cette étape.`
        : "";
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    setFailure("");
    const { error } = await supabase.rpc("admin_adjust_score", {
      p_candidate_id: candidateId,
      p_stage: stage,
      p_kind: kind,
      p_delta: Number(delta),
      p_payment_reference: reference.trim() || null,
      p_reason: reason.trim(),
      p_allow_closed_correction: closedCorrection,
    });
    if (error) {
      const knownErrors: Record<string, string> = {
        schedule_required: "Horaire manquant : configurez d’abord la période de vote et la prestation du candidat dans Calendrier.",
        round_window_required: "Période de vote incomplète : définissez son ouverture et sa clôture dans Calendrier.",
        voting_not_open: "La période de vote n’est pas encore ouverte.",
        voting_closed: "La période est clôturée. Cochez la correction exceptionnelle uniquement si elle est justifiée.",
      };
      setFailure(knownErrors[error.message] ?? error.message);
      return;
    }
    setNotice(`${kind === "votes" ? "Voix" : "Billets"} mis à jour. L’opération est inscrite dans l’historique immuable.`);
    setDelta(""); setReference(""); setReason(""); setClosedCorrection(false);
    await onReload();
  };
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Voix & billets</h2><p>Saisies manuelles après vérification. Les voix exigent un calendrier configuré; les billets restent indépendants. Tout retrait ou correction exige un motif.</p></div></div>
      <div className="split-admin">
        <div className="admin-panel">
          <div className="panel-title"><Vote size={17} /><h3>Enregistrer une opération</h3></div>
          <form className="form-grid compact-form" onSubmit={(event) => void submit(event)}>
            {voteBlockReason && <div className="notice notice-warn full-span"><CircleAlert size={17} /><div><span>{voteBlockReason}</span><button type="button" className="link-button" onClick={onOpenPlanning}>Ouvrir le calendrier <ArrowRight size={14} /></button></div></div>}
            <label className="full-span">Candidat<select value={candidateId} onChange={(event) => setCandidateId(event.target.value)} required><option value="">Choisir un candidat</option>{candidates.filter((candidate) => ["approved", "competing", "finalist"].includes(candidate.status)).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.number ?? "—"} · {candidate.name}</option>)}</select></label>
            <label>Étape<select value={stage} onChange={(event) => setStage(event.target.value as Stage)}>{STAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
            <label>Type<select value={kind} onChange={(event) => setKind(event.target.value as "votes" | "tickets")}><option value="votes">Voix</option><option value="tickets">Billets</option></select></label>
            <label className="full-span">Quantité à attribuer ou retirer<input type="number" step="1" required value={delta} onChange={(event) => setDelta(event.target.value)} placeholder="Ex. 10 ou -2 pour retirer" /></label>
            <label className="full-span">Référence M-Pesa <span className="optional">(facultative, mais unique)</span><input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={120} /></label>
            <label className="full-span">Motif de vérification / correction<textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} /><small>Motif de 5 à 500 caractères requis.</small></label>
            <label className="full-span check-label"><input type="checkbox" checked={closedCorrection} onChange={(event) => setClosedCorrection(event.target.checked)} /> Correction exceptionnelle après la clôture (motif obligatoire et auditée)</label>
            <button className="button button-gold full-span" disabled={!candidateId || !delta.trim() || !Number.isInteger(Number(delta)) || Number(delta) === 0 || reason.trim().length < 5 || Boolean(voteBlockReason)}>Enregistrer l’opération <Check size={16} /></button>
          </form>
        </div>
        <div className="admin-panel score-rates">
          <div className="panel-title"><Sparkles size={17} /><h3>Calcul des points</h3></div>
          <div className="rate-line"><span>Voix</span><strong>min(voix ÷ 500 × 20, 20)</strong></div>
          <div className="rate-line"><span>Billets</span><strong>min(billets ÷ 40 × 30, 30)</strong></div>
          <div className="rate-line"><span>Jury collectif</span><strong>0 à 50 points</strong></div>
          <div className="rate-total"><span>Total officiel</span><strong>/100</strong></div>
          <p>Le compteur brut continue de progresser au-delà du plafond de points. Finale et demi-finale sont indépendantes.</p>
        </div>
      </div>
      <div className="admin-panel ledger-panel">
        <div className="panel-title"><Clock3 size={17} /><h3>Dernières écritures immuables</h3></div>
        <div className="mini-ledger">{ledger.slice(0, 8).map((entry) => (
          <div className="mini-ledger-row" key={entry.id}><time>{formatDate(entry.createdAt)}</time><strong>{entry.candidateName}</strong><span>{stageLabel(entry.stage)} · {entry.kind === "votes" ? "Voix" : "Billets"}</span><b className={entry.delta > 0 ? "positive" : "negative"}>{entry.delta > 0 ? "+" : ""}{entry.delta}</b><small>{entry.reason}</small></div>
        ))}{!ledger.length && <p className="muted-copy">Aucune opération enregistrée.</p>}</div>
      </div>
    </div>
  );
}

function AdminPlanning({
  candidates,
  rounds,
  setNotice,
  setFailure,
  onReload,
}: {
  candidates: AdminCandidate[];
  rounds: RoundSetting[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
  onReload: () => Promise<void>;
}) {
  const [stage, setStage] = useState<Stage>("semifinal");
  const [windowForm, setWindowForm] = useState({ opensAt: "", closesAt: "", timezone: "Africa/Kinshasa", reason: "" });
  const [performanceForm, setPerformanceForm] = useState({ candidateId: "", scheduledAt: "", reason: "" });
  const initializedStage = useRef<Stage | null>(null);
  useEffect(() => {
    const current = rounds.find((round) => round.stage === stage);
    if (!current || initializedStage.current === stage) return;
    initializedStage.current = stage;
    setWindowForm((form) => ({
      ...form,
      opensAt: current.opensAt ? dateTimeInZone(current.opensAt, current.timezone) : "",
      closesAt: current.closesAt ? dateTimeInZone(current.closesAt, current.timezone) : "",
      timezone: current.timezone,
    }));
  }, [rounds, stage]);
  const saveWindow = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    setFailure("");
    let opensAt: string;
    let closesAt: string;
    try {
      opensAt = localDateTimeInZone(windowForm.opensAt, windowForm.timezone);
      closesAt = localDateTimeInZone(windowForm.closesAt, windowForm.timezone);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Dates invalides.");
      return;
    }
    const { error } = await supabase.rpc("admin_set_competition_window", {
      p_stage: stage,
      p_opens_at: opensAt,
      p_closes_at: closesAt,
      p_timezone: windowForm.timezone,
      p_reason: windowForm.reason.trim(),
    });
    if (error) { setFailure(error.message); return; }
    setNotice(`Période de la ${stageLabel(stage).toLocaleLowerCase("fr")} enregistrée.`);
    setWindowForm({ ...windowForm, reason: "" });
    await onReload();
  };
  const savePerformance = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    setFailure("");
    let scheduledAt: string;
    try {
      scheduledAt = localDateTimeInZone(performanceForm.scheduledAt, windowForm.timezone);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Date invalide.");
      return;
    }
    const { error } = await supabase.rpc("admin_schedule_performance", {
      p_candidate_id: performanceForm.candidateId,
      p_stage: stage,
      p_scheduled_at: scheduledAt,
      p_reason: performanceForm.reason.trim(),
    });
    if (error) { setFailure(error.message); return; }
    setNotice("Horaire de prestation enregistré. Les voix de ce candidat ferment 15 minutes après sa prestation, au plus tard à la clôture de l’étape.");
    setPerformanceForm({ candidateId: "", scheduledAt: "", reason: "" });
    await onReload();
  };
  const currentRound = rounds.find((round) => round.stage === stage);
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Calendrier configurable</h2><p>Fuseau par défaut Africa/Kinshasa · la clôture des voix est contrôlée côté serveur.</p></div></div>
      <div className="segmented stage-switch">{STAGES.map((item) => <button key={item.id} className={stage === item.id ? "selected" : ""} onClick={() => setStage(item.id)}>{item.label}</button>)}</div>
      <div className="admin-panel schedule-current"><CalendarDays size={18} /><div><strong>{stageLabel(stage)}</strong><span>{currentRound?.opensAt && currentRound?.closesAt ? `${formatDate(currentRound.opensAt)} — ${formatDate(currentRound.closesAt)} · ${currentRound.timezone}` : "Aucune période configurée"}</span></div></div>
      <div className="split-admin">
        <div className="admin-panel">
          <div className="panel-title"><Clock3 size={17} /><h3>Période générale</h3></div>
          <form className="form-grid compact-form" onSubmit={(event) => void saveWindow(event)}>
            <label>Ouverture<input required type="datetime-local" value={windowForm.opensAt} onChange={(event) => setWindowForm({ ...windowForm, opensAt: event.target.value })} /></label>
            <label>Clôture<input required type="datetime-local" value={windowForm.closesAt} onChange={(event) => setWindowForm({ ...windowForm, closesAt: event.target.value })} /></label>
            <label className="full-span">Fuseau horaire<input required value={windowForm.timezone} onChange={(event) => setWindowForm({ ...windowForm, timezone: event.target.value })} placeholder="Africa/Kinshasa" /><small>Ex. Africa/Kinshasa · vérifié par la base de données</small></label>
            <label className="full-span">Motif<textarea required minLength={5} maxLength={500} value={windowForm.reason} onChange={(event) => setWindowForm({ ...windowForm, reason: event.target.value })} rows={2} /><small>Motif de 5 à 500 caractères requis.</small></label>
            <button className="button button-gold full-span" disabled={!windowForm.opensAt || !windowForm.closesAt || !windowForm.timezone.trim() || windowForm.reason.trim().length < 5}>Enregistrer la période</button>
          </form>
        </div>
        <div className="admin-panel">
          <div className="panel-title"><CalendarDays size={17} /><h3>Prestation par candidat</h3></div>
          <form className="form-grid compact-form" onSubmit={(event) => void savePerformance(event)}>
            <label className="full-span">Candidat<select required value={performanceForm.candidateId} onChange={(event) => setPerformanceForm({ ...performanceForm, candidateId: event.target.value })}><option value="">Choisir un candidat</option>{candidates.filter((candidate) => candidate.status !== "pending" && candidate.status !== "disabled").map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.number ?? "—"} · {candidate.name}</option>)}</select></label>
            <label className="full-span">Date et heure de prestation<input required type="datetime-local" value={performanceForm.scheduledAt} onChange={(event) => setPerformanceForm({ ...performanceForm, scheduledAt: event.target.value })} /><small>Heure saisie dans le fuseau « {windowForm.timezone} » configuré ci-dessus.</small></label>
            <label className="full-span">Motif<textarea required minLength={5} maxLength={500} value={performanceForm.reason} onChange={(event) => setPerformanceForm({ ...performanceForm, reason: event.target.value })} rows={2} /><small>Motif de 5 à 500 caractères requis.</small></label>
            <button className="button button-gold full-span" disabled={!performanceForm.candidateId || !performanceForm.scheduledAt || performanceForm.reason.trim().length < 5}>Enregistrer l’horaire</button>
          </form>
        </div>
      </div>
    </div>
  );
}

function AdminJury({
  candidates,
  setNotice,
  setFailure,
  onReload,
}: {
  candidates: AdminCandidate[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
  onReload: () => Promise<void>;
}) {
  const [stage, setStage] = useState<Stage>("semifinal");
  const [scoreCandidateId, setScoreCandidateId] = useState("");
  const [tieCandidateId, setTieCandidateId] = useState("");
  const [score, setScore] = useState("");
  const [reason, setReason] = useState("");
  const [priority, setPriority] = useState("");
  const [tieReason, setTieReason] = useState("");
  const saveScore = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_jury_score", { p_candidate_id: scoreCandidateId, p_stage: stage, p_score: Number(score), p_reason: reason.trim() });
    if (error) { setFailure(error.message); return; }
    setFailure("");
    setNotice("Note collective du jury enregistrée. Elle reste privée jusqu’à la publication officielle.");
    setReason("");
    await onReload();
  };
  const saveTie = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    const { error } = await supabase.rpc("admin_set_tie_break", { p_candidate_id: tieCandidateId, p_stage: stage, p_priority: Number(priority), p_reason: tieReason.trim() });
    if (error) { setFailure(error.message); return; }
    setFailure("");
    setNotice("Décision de départage enregistrée et auditée.");
    setTieReason("");
    await onReload();
  };
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Jury & égalités</h2><p>Une note collective par candidat et par étape. Aucun résultat jury n’est public avant publication.</p></div></div>
      <div className="segmented stage-switch">{STAGES.map((item) => <button key={item.id} className={stage === item.id ? "selected" : ""} onClick={() => setStage(item.id)}>{item.label}</button>)}</div>
      <div className="split-admin">
        <div className="admin-panel"><div className="panel-title"><Trophy size={17} /><h3>Note collective du jury</h3></div>
          <form className="form-grid compact-form" onSubmit={(event) => void saveScore(event)}>
            <label className="full-span">Candidat<select required value={scoreCandidateId} onChange={(event) => setScoreCandidateId(event.target.value)}><option value="">Choisir un candidat</option>{candidates.filter((candidate) => candidate.status !== "pending").map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.number ?? "—"} · {candidate.name}</option>)}</select></label>
            <label className="full-span">Note sur 50<input required type="number" min="0" max="50" step="0.01" value={score} onChange={(event) => setScore(event.target.value)} /></label>
            <label className="full-span">Motif / référence de délibération<textarea required minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} rows={3} /><small>Motif de 5 à 500 caractères requis.</small></label>
            <button className="button button-gold full-span" disabled={!scoreCandidateId || !score.trim() || !Number.isFinite(Number(score)) || Number(score) < 0 || Number(score) > 50 || reason.trim().length < 5}>Enregistrer la note</button>
          </form>
        </div>
        <div className="admin-panel"><div className="panel-title"><Trophy size={17} /><h3>Décision d’égalité</h3></div>
          <form className="form-grid compact-form" onSubmit={(event) => void saveTie(event)}>
            <label className="full-span">Candidat prioritaire<select required value={tieCandidateId} onChange={(event) => setTieCandidateId(event.target.value)}><option value="">Choisir un candidat</option>{candidates.filter((candidate) => candidate.status !== "pending").map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.number ?? "—"} · {candidate.name}</option>)}</select></label>
            <label className="full-span">Priorité de départage<input required type="number" min="1" step="1" value={priority} onChange={(event) => setPriority(event.target.value)} placeholder="1 = premier" /></label>
            <label className="full-span">Justification<textarea required minLength={5} maxLength={500} value={tieReason} onChange={(event) => setTieReason(event.target.value)} rows={3} /><small>Justification de 5 à 500 caractères requise.</small></label>
            <button className="button button-outline-dark full-span" disabled={!tieCandidateId || !priority.trim() || !Number.isInteger(Number(priority)) || Number(priority) < 1 || tieReason.trim().length < 5}>Enregistrer le départage</button>
          </form>
        </div>
      </div>
    </div>
  );
}

function AdminResults({
  candidates,
  setNotice,
  setFailure,
  onReload,
}: {
  candidates: AdminCandidate[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
  onReload: () => Promise<void>;
}) {
  const [stage, setStage] = useState<Stage>("semifinal");
  const [reason, setReason] = useState("");
  const publish = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase) return;
    const { data, error } = await supabase.rpc("admin_publish_results", { p_stage: stage, p_reason: reason.trim() });
    if (error) { setFailure(error.message); return; }
    setFailure("");
    setNotice(`Résultats officiels de la ${stageLabel(stage).toLocaleLowerCase("fr")} publiés — version ${data}. Le public voit maintenant cette version.`);
    setReason("");
    await onReload();
  };
  const exportXlsx = async () => {
    const rows = candidates.map((candidate) => {
      const stats = stage === "semifinal" ? candidate.semifinal : candidate.final;
      const jury = stage === "semifinal" ? candidate.jurySemifinal : candidate.juryFinal;
      const score = scoreSummary(stats.votes, stats.tickets);
      return {
        Numéro: candidate.number ?? "",
        Candidat: candidate.name,
        Discipline: candidate.discipline === "slam" ? "Slam" : "Éloquence",
        Statut: statusLabels[candidate.status],
        Voix: stats.votes,
        Billets: stats.tickets,
        "Points voix /20": score.votePoints,
        "Points billets /30": score.ticketPoints,
        "Jury /50": jury ?? "",
        "Total /100": jury === null ? "" : Number((score.provisionalPoints + jury).toFixed(2)),
      };
    });
    try {
      await downloadXlsx(rows, stage === "semifinal" ? "Demi-finale" : "Finale", `acel-resultats-${stage}.xlsx`);
      setFailure("");
    } catch (reason) {
      setFailure(reason instanceof Error ? `Export XLSX impossible : ${reason.message}` : "Export XLSX impossible.");
    }
  };
  const exportPdf = () => window.print();
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Publications & exports</h2><p>Une publication crée une version officielle immuable, visible publiquement.</p></div></div>
      <div className="segmented stage-switch">{STAGES.map((item) => <button key={item.id} className={stage === item.id ? "selected" : ""} onClick={() => setStage(item.id)}>{item.label}</button>)}</div>
      <div className="split-admin">
        <div className="admin-panel publish-card"><div className="panel-title"><ShieldCheck size={17} /><h3>Publier les résultats</h3></div>
          <p>Vérifiez les notes du jury et les opérations avant publication. Le classement du public ne change pas silencieusement.</p>
          <form className="form-grid compact-form" onSubmit={(event) => void publish(event)}>
            <label className="full-span">Motif / référence de décision<textarea required minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} rows={3} /><small>Motif de 5 à 500 caractères requis.</small></label>
            <button className="button button-gold full-span" disabled={reason.trim().length < 5}>Publier une nouvelle version</button>
          </form>
        </div>
        <div className="admin-panel"><div className="panel-title"><ArrowDownToLine size={17} /><h3>Exporter les données</h3></div>
          <p>Export administratif de l’étape choisie, depuis les données Supabase authentifiées.</p>
          <div className="export-actions"><button className="button button-outline-dark" onClick={exportXlsx}><ArrowDownToLine size={16} /> Télécharger XLSX</button><button className="button button-outline-dark" onClick={exportPdf}><ArrowDownToLine size={16} /> Imprimer / PDF</button></div>
          <span className="small-note">L’export PDF utilise la fonction d’impression de votre navigateur.</span>
        </div>
      </div>
      <div className="admin-panel">
        <div className="panel-title"><Trophy size={17} /><h3>Aperçu des scores {stageLabel(stage).toLocaleLowerCase("fr")}</h3></div>
        <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Candidat</th><th>Voix</th><th>Billets</th><th>Jury /50</th><th>Provisoire /50</th><th>Total /100</th></tr></thead>
          <tbody>{candidates.map((candidate) => {
            const stats = stage === "semifinal" ? candidate.semifinal : candidate.final;
            const jury = stage === "semifinal" ? candidate.jurySemifinal : candidate.juryFinal;
            const points = scoreSummary(stats.votes, stats.tickets).provisionalPoints;
            return <tr key={candidate.id}><td><strong>{candidate.name}</strong><small>{candidate.number ?? "—"}</small></td><td>{stats.votes}</td><td>{stats.tickets}</td><td>{jury ?? "Privé"}</td><td>{points.toFixed(2)}</td><td>{jury === null ? "—" : (points + jury).toFixed(2)}</td></tr>;
          })}</tbody></table></div>
      </div>
    </div>
  );
}

function AdminHistory({
  candidates,
  audit,
  ledger,
  setNotice,
  setFailure,
}: {
  candidates: AdminCandidate[];
  audit: AuditEntry[];
  ledger: LedgerEntry[];
  setNotice: (text: string) => void;
  setFailure: (text: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "votes" | "tickets">("all");
  const matchingLedger = ledger.filter((entry) => (filter === "all" || entry.kind === filter)
    && `${entry.candidateName} ${entry.candidateNumber ?? ""} ${entry.reason} ${entry.paymentReference ?? ""}`.toLocaleLowerCase("fr").includes(search.toLocaleLowerCase("fr")));
  const exportAudit = async () => {
    try {
      const auditRows = audit.map((entry) => ({
        ...entry,
        before_value: entry.before_value ? JSON.stringify(entry.before_value) : "",
        after_value: entry.after_value ? JSON.stringify(entry.after_value) : "",
      }));
      const candidateRows = candidates.map(({ id, name, number, status, email, phone }) => ({ id, name, number: number ?? "", status: statusLabels[status], email, phone }));
      await downloadWorkbook([
        { name: "Audit", rows: auditRows },
        { name: "Voix et billets", rows: ledger },
        { name: "Candidats", rows: candidateRows },
      ], "acel-export-administration.xlsx");
      setFailure("");
      setNotice("Export administratif XLSX téléchargé.");
    } catch (reason) {
      setFailure(reason instanceof Error ? `Export XLSX impossible : ${reason.message}` : "Export XLSX impossible.");
    }
  };
  return (
    <div className="admin-pane">
      <div className="pane-heading"><div><h2>Historique & audit</h2><p>Journal des opérations, motifs et états avant/après. L’historique est en lecture seule.</p></div><button className="button button-outline-dark" onClick={exportAudit}><ArrowDownToLine size={16} /> Export XLSX</button></div>
      <div className="history-filters"><input placeholder="Chercher nom, référence, motif…" value={search} onChange={(event) => setSearch(event.target.value)} /><select className="compact-select" value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}><option value="all">Voix & billets</option><option value="votes">Voix</option><option value="tickets">Billets</option></select></div>
      <div className="admin-panel"><div className="panel-title"><Vote size={17} /><h3>Écritures de voix & billets ({matchingLedger.length})</h3></div>
        <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Date</th><th>Candidat / étape</th><th>Type</th><th>Avant → après</th><th>Référence</th><th>Motif</th><th>Admin</th></tr></thead>
          <tbody>{matchingLedger.map((entry) => <tr key={entry.id}><td>{formatDate(entry.createdAt)}</td><td><strong>{entry.candidateName}</strong><small>{entry.candidateNumber ?? "—"} · {stageLabel(entry.stage)}</small></td><td>{entry.kind === "votes" ? "Voix" : "Billets"}</td><td><span className={entry.delta > 0 ? "positive" : "negative"}>{entry.before} → {entry.after}</span></td><td>{entry.paymentReference ?? "—"}</td><td>{entry.reason}</td><td className="mono">{entry.adminUserId.slice(0, 8)}</td></tr>)}</tbody>
        </table>{!matchingLedger.length && <div className="empty-inline">Aucune opération correspondante.</div>}</div>
      </div>
      <div className="admin-panel audit-panel"><div className="panel-title"><ShieldCheck size={17} /><h3>Journal des décisions ({audit.length})</h3></div>
        <div className="audit-list">{audit.slice(0, 100).map((entry) => <div className="audit-row" key={entry.id}><div className="audit-mark"><Check size={13} /></div><div><strong>{entry.action.replaceAll("_", " ")}</strong><span>{entry.entity_type} · {entry.entity_id}</span><small>{entry.reason}</small></div><time>{formatDate(entry.created_at)}</time></div>)}</div>
      </div>
    </div>
  );
}

function StatCard({ label, value, icon, accent = false }: { label: string; value: string | number; icon: React.ReactNode; accent?: boolean }) {
  return <div className={accent ? "stat-card accent" : "stat-card"}><div className="stat-icon">{icon}</div><span>{label}</span><strong>{value}</strong></div>;
}

function PageIntro({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <div className="page-intro"><span className="eyebrow muted">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>;
}

function stageLabel(stage: Stage) {
  return stage === "semifinal" ? "Demi-finale" : "Finale";
}

function formatDate(value: string, timeZone = "Africa/Kinshasa") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
}

function formatRemaining(milliseconds: number) {
  const totalMinutes = Math.floor(milliseconds / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days} j ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

type ExportRow = Record<string, string | number | boolean | null>;

async function downloadXlsx(rows: ExportRow[], sheetName: string, filename: string) {
  await downloadWorkbook([{ name: sheetName, rows }], filename);
}

async function downloadWorkbook(sheets: { name: string; rows: ExportRow[] }[], filename: string) {
  const bytes = buildXlsx(sheets);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default App;
