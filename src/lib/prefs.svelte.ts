import { browser } from '$app/env';
import { DEFAULT_FILL, DEFAULT_USER } from './bubble-colour';
import { parseHex, readableTextOn } from '#lib/contrast.js';
import type { ListFilter } from './grouping';
import { clampSidebar, DEFAULT_SIDEBAR } from './sidebar';

export type GroupBy = 'workspace' | 'machine' | 'status' | 'harness' | 'none';
export type SortBy = 'status-title' | 'title' | 'recent';
export type PreviewMode = 'activity' | 'cwd' | 'none';
export type Theme = 'light' | 'dark' | 'system';
export type KeyStripMode = 'always' | 'peek';
export type BackTo = 'home' | 'history';

/**
 * How often a bubble carries the time.
 *
 *   off   never
 *   runs  once per run of turns from the same speaker, on its last bubble —
 *         a burst of five replies in the same minute gets one stamp, not five
 *   all   every bubble
 */
export type MessageTime = 'off' | 'runs' | 'all';

/**
 * Which sub-agents the strip above a conversation carries.
 *
 *   off       none; the Task rows in the transcript still open them
 *   running   only the ones still working, with the finished behind a count
 *   all       every sub-agent this session has ever spawned
 */
export type SubagentStrip = 'off' | 'running' | 'all';

/**
 * What the drawer offers for getting home, on a phone.
 *
 * The drawer covers the whole screen, header included, so the mark in the
 * header — which is a link to the agents list — cannot be reached while it is
 * open. Something in the drawer has to stand in for it.
 *
 *   mark  the collie, the same control as the header's
 *   icon  a plain home glyph
 *   off   nothing; close the drawer and use the header
 */
export type DrawerHome = 'mark' | 'icon' | 'off';

/**
 * When one of the header's three controls is drawn.
 *
 * The same three answers for each of them, because they sit side by side and
 * a control that appears under different rules from its neighbour is a
 * control you have to think about.
 *
 *   always  every screen, every width
 *   mobile  only where there is a touch screen
 *   off     never
 */
export type ChromeWhen = 'always' | 'mobile' | 'off';

/**
 * Whether the Latest button rides down to the bottom or simply arrives.
 *
 * 'auto' asks the browser, which is the right default — someone who has
 * turned motion down at the system level means it. But the browser is not
 * always right about that: it reads the setting through a desktop portal, and
 * a machine whose animations are plainly on can still report `reduce`. When
 * that happens there is nothing on the page to argue with, so the glide looks
 * broken rather than switched off.
 */
export type Motion = 'auto' | 'full' | 'none';

/**
 * The pull request the branch is on, beside the branch.
 *
 *   off     nothing; the branch alone, as before
 *   number  the number and whether it is open, merged or closed
 *   checks  that, and one mark for how CI is doing
 *
 * Local panes only, and read in the background — see `pullFor`.
 */
export type HeaderPull = 'off' | 'number' | 'checks';

/**
 * The model, and how hard it is being asked to think, in the header.
 *
 * Both are already in the harness's status block, but that is a dense row of
 * glyphs and quotas you read when you go looking. These two change what an
 * answer is worth and what it costs, so they are worth a glance rather than a
 * hunt.
 */
export type HeaderModel = 'off' | 'model' | 'model-effort';

/** Which clock a time is written on, when the locale's own is not wanted. */
export type ClockFormat = 'auto' | 'h24' | 'h12';

/** Whether the app makes a noise when an agent's state changes. */
export type SoundAlerts = 'off' | 'attention' | 'all';

/** How a status shows in the sidebar — herdr's own `status_indicators`. */
export type StatusIndicators = 'dot' | 'symbol' | 'text';

/** How far each area can be scaled, in percent, and the step a slider moves in. */
export const SCALE_MIN = 100;
export const SCALE_MAX = 200;
export const SCALE_STEP = 5;

/** The home list: a card per agent, or a line per agent like Herdr's list. */
export type HomeView = 'cards' | 'rows';

/** The side list: both sections, or just one with the whole panel. */
export type TreeShow = 'both' | 'spaces' | 'agents';
/** A row's detail: compact is one line, normal adds what the agent is doing. */
export type TreeDetail = 'normal' | 'compact';
/** Agents an agent started: under it, mixed in at the top, or left out. */
export type TreeKids = 'nested' | 'flat' | 'hidden';

/**
 * Where a harness's own colour lands on its bubble.
 *
 *   edge  the border only
 *   tint  the border, and a faint blend of it in the fill
 *   fill  the border, and the fill AT FULL STRENGTH — the loudest option,
 *         and the only one that has to re-pick the text colour to stay
 *         readable on it
 *   off   nowhere; the border falls back to the neutral edge
 */
export type HarnessAccent = 'edge' | 'tint' | 'fill' | 'off';

/** A fill is laid flat, or fades away from the speaker's own tail corner. */
export type FillStyle = 'solid' | 'gradient';

/**
 * What the far end of a fill gradient fades TO.
 *
 *   auto     derived from the fill so the text stays readable by construction
 *   harness  the agent's own colour, so the bubble carries who is speaking
 *   custom   a colour picked below
 */
export type GradientEnd = 'auto' | 'harness' | 'custom';

/*
 * A bubble's fill and its border are independent: either, both, or neither.
 * Border alone is the outline look, fill alone is the older solid bubble,
 * both gives a filled bubble with a rule, and neither leaves the text bare
 * on the page. Each has its own colour per side.
 */
export type ToolDetail = 'formatted' | 'tree' | 'json';
export type PaneView = 'auto' | 'conversation' | 'terminal';
export type TerminalFit = 'fit' | 'wrap' | 'native';
export type TerminalDensity = 'compact' | 'comfortable';

/** Herdr's Agents-panel modes: an attention queue, or stable Space groups. */
export type AgentOrder = 'priority' | 'grouped';
export type StatusPosition = 'header' | 'bottom';
export type WorkControl = 'inline' | 'header';

export interface Prefs {
	v: number;
	groupBy: GroupBy;
	/**
	 * The badge at the top of the list that is lit, narrowing it to one status
	 * or to panes with unpushed work. Null is the whole list.
	 *
	 * Persisted, and not only so it survives a reload: the conversation swipes
	 * through `flatOrder`, which must walk the list you can actually see. A
	 * page-local filter would leave "next" stepping onto rows that are not on
	 * screen.
	 */
	listFilter: ListFilter | null;
	/**
	 * The one machine the list is narrowed to, by its label: empty for this
	 * computer, null for every machine. Persisted for the same reason as
	 * `listFilter`, which it combines with.
	 */
	machineFilter: string | null;
	sort: SortBy;
	/**
	 * What the phone's back gesture does, on every screen but the agents list.
	 *
	 * 'home' is the default: once you have left the agents list, every move
	 * REPLACES the history entry, so back is always one step to the list. That
	 * is what the gesture is for on a phone, and it was asked for explicitly; a
	 * swipe or the tab strip is how you move sideways. It used to cover only
	 * the conversation page, and four folders deep in Files was five backs.
	 * The rules live in `#lib/back`.
	 *
	 * 'history': every move pushes, and back retraces them one at a time. Ten
	 * gestures to get home after a few minutes of switching is the behaviour
	 * this option exists to restore, for anyone who wants it.
	 */
	backTo: BackTo;
	/**
	 * The grouping chips on `/`. They used to appear only after grouping had
	 * been changed in Settings, which meant they were invisible on a fresh
	 * load and looked like a bug. Visible by default, and switchable.
	 */
	showGrouping: boolean;
	rollup: boolean;
	preview: PreviewMode;
	theme: Theme;
	monoSize: number;
	keyStrip: KeyStripMode;
	/** Show tool calls and their results in a conversation by default. */
	showWork: boolean;
	/** Show the agent's thinking as separate, quiet transcript rows. */
	showThinking: boolean;
	/**
	 * How the harness's accent reaches a bubble. 'edge' is a stripe down the
	 * side; 'tint' blends it into the background, which muddies every theme
	 * colour it touches; 'off' leaves the bubble alone.
	 */
	harnessAccent: HarnessAccent;
	statusIndicators: StatusIndicators;
	/** Herdr's section names and order, status colours and marks, instead of bordr's own. */
	herdrLook: boolean;
	/**
	 * Herdr's layout for the side list: status sections, started agents under
	 * their parent, and the most recent change first within a status.
	 */
	herdrLayout: boolean;
	/**
	 * How big each area is drawn, in percent: text, padding and icons together,
	 * so a bigger button never leaves a small word in a big box.
	 */
	scaleAnswers: number;
	scaleComposer: number;
	scaleHeader: number;
	scaleMenu: number;
	scaleOther: number;
	/** Which sections of the side list are shown. */
	treeShow: TreeShow;
	homeView: HomeView;
	treeDetail: TreeDetail;
	treeKids: TreeKids;
	/** Show the plain shells an agent started (`>_ ci-2546`) under it. */
	showShells: boolean;
	soundAlerts: SoundAlerts;
	/** Collapse a run of tool-only turns into one expandable group. */
	groupTools: boolean;
	bubbleFill: boolean;
	fillStyle: FillStyle;
	gradientEnd: GradientEnd;
	userGradientEnd: string;
	agentGradientEnd: string;
	/** A bubble's pointer. Off leaves the squared corner and nothing else. */
	bubbleTails: boolean;
	bubbleBorder: boolean;
	/** Rule thickness in px. */
	bubbleBorderWidth: number;
	userBorder: string;
	agentBorder: string;
	/** Render tool input for reading, as a collapsible tree, or as raw JSON. */
	toolDetail: ToolDetail;
	/** How the sidebar's Agents panel is ordered, matching Herdr's toggle. */
	agentOrder: AgentOrder;
	/**
	 * How much of the sidebar the workspaces section takes, 0.15 to 0.75.
	 * Dragged by the divider between the two sections.
	 */
	sidebarSplit: number;
	/**
	 * How wide the desktop sidebar is, in pixels. Dragged by its right edge,
	 * clamped by the resizer so a stored value from anywhere cannot make it
	 * unusable.
	 */
	sidebarWidth: number;
	/** The desktop session tree, open or collapsed out of the way. */
	sidebarOpen: boolean;
	/** Draw a tab's panes as herdr's real split, rather than one pane at a time. */
	splitPanes: boolean;
	/**
	 * A pane as its transcript, or as the terminal screen with a prompt line.
	 * 'auto' picks per pane: a shell has no transcript to render.
	 */
	paneView: PaneView;
	/** How a screen wider than the window is made to fit it. */
	terminalFit: TerminalFit;
	/** How tightly the terminal's rows are packed. */
	terminalDensity: TerminalDensity;
	/** The harness's status row, and where the terminal is looking, on each list row. */
	listDetail: boolean;
	/** The git branch under each workspace in the tree. */
	/**
	 * Delivery marks on your own messages: a spinner while the request is in
	 * flight, one tick once herdr has it, two once the agent has picked it up.
	 */
	/**
	 * Put the number of agents waiting on the app's own icon.
	 *
	 * A notification cannot still be there tomorrow; a badge can — which is
	 * the argument for it and, for anyone who keeps a clean home screen, the
	 * argument against.
	 */
	appBadge: boolean;
	messageTicks: boolean;
	/** How often a message carries the time it was written. */
	messageTime: MessageTime;
	/** Which sub-agents appear in the strip above a conversation. */
	subagentStrip: SubagentStrip;
	/** What the phone drawer offers for getting back to the agents list. */
	drawerHome: DrawerHome;
	/**
	 * The header's three controls: an arrow back to the agents list, the
	 * menu that opens the session tree, and the collie, which is also a link
	 * to the list.
	 */
	backButton: ChromeWhen;
	menuButton: ChromeWhen;
	logoButton: ChromeWhen;
	/**
	 * The tab strip under the title.
	 *
	 * A row of the tabs in this workspace, and the panes in this tab. Worth 40px
	 * of a 179px header, so it is worth being able to decide about — swiping
	 * already moves between the same panes.
	 */
	tabStrip: ChromeWhen;
	/** Whether "Latest" glides to the bottom or jumps there. */
	motion: Motion;
	/** The pull request and its CI, beside the branch in the header. */
	headerPull: HeaderPull;
	/** The model and effort on the conversation header's location row. */
	headerModel: HeaderModel;
	/** Which clock that time is written on; 'auto' follows the device. */
	clockFormat: ClockFormat;
	/** The herdr tab name on list rows and in the sidebar. */
	showTabName: boolean;
	showBranches: boolean;
	/** The round-trip pill beside the connection dot. */
	latencyPill: boolean;
	/** Name an unnamed tab after what is in it, rather than "tab 2". */
	smartTabLabels: boolean;
	/** Render the harness's live verb, elapsed time and tokens while it works. */
	showActivity: boolean;
	/** A glyph beside each harness name. */
	harnessIcons: boolean;
	/** Colour code, diffs and tool input with VS Code's grammars. */
	syntaxHighlight: boolean;
	/** Photos collapse to a strip until tapped. */
	compactImages: boolean;
	/** Offer the harness's own ghost prompt above the composer. */
	showSuggestions: boolean;
	/**
	 * Where the harness's status block sits.
	 *
	 * 'bottom' is the default: under the composer, where the on-screen keyboard
	 * covers it instead of the conversation, and where it is not part of a
	 * header that had grown to 22% of a phone screen. It is reference material
	 * — model, quota, spend — rather than anything you act on, so it belongs
	 * out of the way of the thing you came to read.
	 */
	statusPosition: StatusPosition;
	/** Where the show-tools control lives: with the transcript, or in the header. */
	workControl: WorkControl;
	/**
	 * Which status row to show when the block is collapsed, per harness.
	 * A claude pane and a codex pane care about different lines.
	 */
	statusLine: Record<string, number>;
	enterSends: boolean;
	dictationLang: string;
	/**
	 * Keep dictating until the stop button, restarting the engine every time
	 * it gives up on a pause. Off stops at the first pause, which suits a
	 * one-line reply.
	 */
	dictationHold: boolean;
	/** Swipe across a conversation to cycle agents. Not everyone wants it. */
	swipeAgents: boolean;
	/** Reverse which list neighbour a left or right conversation swipe opens. */
	swipeInverted: boolean;
	/** Bubble styling for the transcript, WhatsApp-style, instead of prefixes. */
	bubbles: boolean;
	userBubble: string;
	userText: string;
	agentBubble: string;
	agentText: string;
}

export const DEFAULTS: Prefs = {
	v: 2,
	groupBy: 'workspace',
	listFilter: null,
	machineFilter: null,
	sort: 'status-title',
	backTo: 'home',
	showGrouping: true,
	rollup: true,
	preview: 'activity',
	theme: 'system',
	monoSize: 11,
	keyStrip: 'peek',
	showWork: true,
	showThinking: true,
	harnessAccent: 'edge',
	statusIndicators: 'dot',
	herdrLook: false,
	herdrLayout: true,
	scaleAnswers: 100,
	scaleComposer: 100,
	scaleHeader: 100,
	scaleMenu: 100,
	scaleOther: 100,
	treeShow: 'both',
	homeView: 'cards',
	treeDetail: 'normal',
	treeKids: 'nested',
	showShells: true,
	soundAlerts: 'attention',
	groupTools: true,
	bubbleFill: false,
	fillStyle: 'gradient',
	gradientEnd: 'auto',
	userGradientEnd: '',
	agentGradientEnd: '',
	bubbleTails: true,
	bubbleBorder: true,
	bubbleBorderWidth: 2,
	userBorder: '',
	agentBorder: '',
	toolDetail: 'formatted',
	agentOrder: 'priority',
	sidebarSplit: 0.4,
	sidebarWidth: DEFAULT_SIDEBAR,
	sidebarOpen: true,
	splitPanes: true,
	paneView: 'auto',
	terminalFit: 'fit',
	terminalDensity: 'comfortable',
	listDetail: true,
	appBadge: true,
	messageTicks: true,
	messageTime: 'runs',
	subagentStrip: 'running',
	drawerHome: 'mark',
	backButton: 'always',
	menuButton: 'always',
	logoButton: 'always',
	tabStrip: 'always',
	motion: 'auto',
	headerPull: 'checks',
	headerModel: 'model-effort',
	clockFormat: 'auto',
	showTabName: true,
	showBranches: true,
	latencyPill: true,
	smartTabLabels: true,
	showActivity: true,
	harnessIcons: true,
	syntaxHighlight: true,
	compactImages: true,
	showSuggestions: true,
	statusPosition: 'bottom',
	workControl: 'inline',
	statusLine: {},
	enterSends: false,
	dictationLang: 'en-GB',
	dictationHold: true,
	swipeAgents: true,
	swipeInverted: false,
	bubbles: false,
	/**
	 * Empty means "follow the theme" — see `bubbleColours`. No single hex works
	 * in both: a light agent bubble is legible on the dark page but nearly
	 * invisible against the light one, which is `#f4f5f7`. A picker writes a
	 * concrete value and that wins from then on.
	 */
	userBubble: '',
	userText: '',
	agentBubble: '',
	agentText: ''
};

const KEY = 'bordr-prefs';
/**
 * Bumped when a DEFAULT changes in a way an existing install must pick up.
 * Every field is validated regardless, so this only gates the few that
 * deliberately reset.
 */
const VERSION = 2;
const GROUPS: GroupBy[] = ['workspace', 'machine', 'status', 'harness', 'none'];
const FILTERS: ListFilter[] = ['blocked', 'working', 'done', 'idle', 'unknown', 'dirty'];
const SORTS: SortBy[] = ['status-title', 'title', 'recent'];
const PREVIEWS: PreviewMode[] = ['activity', 'cwd', 'none'];
const THEMES: Theme[] = ['light', 'dark', 'system'];
const STRIPS: KeyStripMode[] = ['always', 'peek'];
const BACKS: BackTo[] = ['home', 'history'];
const MESSAGE_TIMES: MessageTime[] = ['off', 'runs', 'all'];
const SUBAGENT_STRIPS: SubagentStrip[] = ['off', 'running', 'all'];
const DRAWER_HOMES: DrawerHome[] = ['mark', 'icon', 'off'];
const CHROME_WHENS: ChromeWhen[] = ['always', 'mobile', 'off'];
const MOTIONS: Motion[] = ['auto', 'full', 'none'];
const HEADER_PULLS: HeaderPull[] = ['off', 'number', 'checks'];
const HEADER_MODELS: HeaderModel[] = ['off', 'model', 'model-effort'];
const CLOCKS: ClockFormat[] = ['auto', 'h24', 'h12'];
const ACCENTS: HarnessAccent[] = ['edge', 'tint', 'fill', 'off'];
const INDICATORS: StatusIndicators[] = ['dot', 'symbol', 'text'];
/** What the first size setting (normal, large, huge) means as a percentage. */
const LEGACY_SCALE: Record<string, number> = { normal: 100, large: 125, huge: 150 };

function scale(value: unknown, legacy: unknown): number {
	const n =
		typeof value === 'number' && Number.isFinite(value)
			? value
			: (LEGACY_SCALE[String(legacy)] ?? 100);
	return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(n / SCALE_STEP) * SCALE_STEP));
}
const HOME_VIEWS: HomeView[] = ['cards', 'rows'];
const TREE_SHOWS: TreeShow[] = ['both', 'spaces', 'agents'];
const TREE_DETAILS: TreeDetail[] = ['normal', 'compact'];
const TREE_KIDS: TreeKids[] = ['nested', 'flat', 'hidden'];
const SOUNDS: SoundAlerts[] = ['off', 'attention', 'all'];
const FILL_STYLES: FillStyle[] = ['solid', 'gradient'];
const GRADIENT_ENDS: GradientEnd[] = ['auto', 'harness', 'custom'];
const TOOL_DETAILS: ToolDetail[] = ['formatted', 'tree', 'json'];
const AGENT_ORDERS: AgentOrder[] = ['priority', 'grouped'];
const STATUS_POSITIONS: StatusPosition[] = ['header', 'bottom'];
const WORK_CONTROLS: WorkControl[] = ['inline', 'header'];
const PANE_VIEWS: PaneView[] = ['auto', 'conversation', 'terminal'];
const TERMINAL_FITS: TerminalFit[] = ['fit', 'wrap', 'native'];
const TERMINAL_DENSITIES: TerminalDensity[] = ['compact', 'comfortable'];

function pick<T extends string | number>(value: unknown, allowed: T[], fallback: T): T {
	return allowed.includes(value as T) ? (value as T) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

/**
 * Only a real hex colour survives — anything else would reach an inline
 * `style` unchecked. Empty is allowed and means "follow the theme".
 */
function colour(value: unknown, fallback: string): string {
	if (value === '') return '';
	return typeof value === 'string' && parseHex(value) ? value : fallback;
}

/**
 * Merge stored prefs over the defaults, field by field.
 *
 * Anything unrecognised falls back rather than propagating: a hand-edited or
 * half-written localStorage entry must not be able to put the UI into a state
 * with no way back to Settings. A different `v` is read on the same terms —
 * every field is validated anyway, so a version bump costs nothing.
 */
export function normalisePrefs(raw: unknown): Prefs {
	if (typeof raw !== 'object' || raw === null) return { ...DEFAULTS };
	const stored = raw as Partial<Record<keyof Prefs, unknown>>;
	const size = Number(stored.monoSize);
	// The first size setting, kept only to carry it over to the scales.
	const legacyTap = (raw as { tapSize?: unknown }).tapSize;
	return {
		v: VERSION,
		groupBy: pick(stored.groupBy, GROUPS, DEFAULTS.groupBy),
		// Null, not a fallback filter: an unrecognised value must open the whole
		// list, never silently hide rows the reader did not ask to hide.
		listFilter: FILTERS.includes(stored.listFilter as ListFilter)
			? (stored.listFilter as ListFilter)
			: null,
		// Any label herdr could give a machine; null, never a guess, for anything else.
		machineFilter:
			typeof stored.machineFilter === 'string' && stored.machineFilter.length <= 128
				? stored.machineFilter
				: null,
		sort: pick(stored.sort, SORTS, DEFAULTS.sort),
		backTo: pick(stored.backTo, BACKS, DEFAULTS.backTo),
		showGrouping: bool(stored.showGrouping, DEFAULTS.showGrouping),
		rollup: bool(stored.rollup, DEFAULTS.rollup),
		preview: pick(stored.preview, PREVIEWS, DEFAULTS.preview),
		theme: pick(stored.theme, THEMES, DEFAULTS.theme),
		// The Settings slider offers 10-13; anything else is not renderable text.
		monoSize: Number.isFinite(size)
			? Math.min(Math.max(Math.round(size), 10), 13)
			: DEFAULTS.monoSize,
		// One-time migration: the manual controls used to default to Open, and
		// a stored 'always' would otherwise outlive the change forever — a
		// default is only ever read when nothing is stored.
		keyStrip:
			stored.v === VERSION ? pick(stored.keyStrip, STRIPS, DEFAULTS.keyStrip) : DEFAULTS.keyStrip,
		showWork: bool(stored.showWork, DEFAULTS.showWork),
		// Before this setting existed, showWork controlled both tools and thinking.
		// Preserve that old choice on upgrade instead of making hidden thinking
		// suddenly appear; once saved, the two switches are independent.
		showThinking: bool(stored.showThinking, bool(stored.showWork, DEFAULTS.showThinking)),
		harnessAccent: pick(stored.harnessAccent, ACCENTS, DEFAULTS.harnessAccent),
		statusIndicators: pick(stored.statusIndicators, INDICATORS, DEFAULTS.statusIndicators),
		herdrLook: bool(stored.herdrLook, DEFAULTS.herdrLook),
		herdrLayout: bool(stored.herdrLayout, DEFAULTS.herdrLayout),
		scaleAnswers: scale(stored.scaleAnswers, legacyTap),
		scaleComposer: scale(stored.scaleComposer, legacyTap),
		scaleHeader: scale(stored.scaleHeader, legacyTap),
		scaleMenu: scale(stored.scaleMenu, legacyTap),
		scaleOther: scale(stored.scaleOther, legacyTap),
		treeShow: pick(stored.treeShow, TREE_SHOWS, DEFAULTS.treeShow),
		homeView: pick(stored.homeView, HOME_VIEWS, DEFAULTS.homeView),
		treeDetail: pick(stored.treeDetail, TREE_DETAILS, DEFAULTS.treeDetail),
		treeKids: pick(stored.treeKids, TREE_KIDS, DEFAULTS.treeKids),
		showShells: bool(stored.showShells, DEFAULTS.showShells),
		soundAlerts: pick(stored.soundAlerts, SOUNDS, DEFAULTS.soundAlerts),
		groupTools: bool(stored.groupTools, DEFAULTS.groupTools),
		bubbleFill: bool(stored.bubbleFill, DEFAULTS.bubbleFill),
		fillStyle: pick(stored.fillStyle, FILL_STYLES, DEFAULTS.fillStyle),
		gradientEnd: pick(stored.gradientEnd, GRADIENT_ENDS, DEFAULTS.gradientEnd),
		userGradientEnd: colour(stored.userGradientEnd, DEFAULTS.userGradientEnd),
		agentGradientEnd: colour(stored.agentGradientEnd, DEFAULTS.agentGradientEnd),
		bubbleTails: bool(stored.bubbleTails, DEFAULTS.bubbleTails),
		bubbleBorder: bool(stored.bubbleBorder, DEFAULTS.bubbleBorder),
		bubbleBorderWidth: pick(
			Number(stored.bubbleBorderWidth),
			[1, 2, 3],
			DEFAULTS.bubbleBorderWidth
		),
		userBorder: colour(stored.userBorder, DEFAULTS.userBorder),
		agentBorder: colour(stored.agentBorder, DEFAULTS.agentBorder),
		toolDetail: pick(stored.toolDetail, TOOL_DETAILS, DEFAULTS.toolDetail),
		// `workspace` was Bordr's old name for Herdr's `grouped`/`spaces` mode.
		agentOrder:
			stored.agentOrder === 'workspace'
				? 'grouped'
				: pick(stored.agentOrder, AGENT_ORDERS, DEFAULTS.agentOrder),
		// Clamped on read: it comes from storage a person can hand-edit, and a
		// value outside this range collapses one section to nothing.
		sidebarSplit:
			typeof stored.sidebarSplit === 'number' && Number.isFinite(stored.sidebarSplit)
				? Math.min(Math.max(stored.sidebarSplit, 0.15), 0.75)
				: DEFAULTS.sidebarSplit,
		sidebarWidth: clampSidebar(
			typeof stored.sidebarWidth === 'number' ? stored.sidebarWidth : DEFAULTS.sidebarWidth
		),
		sidebarOpen: bool(stored.sidebarOpen, DEFAULTS.sidebarOpen),
		splitPanes: bool(stored.splitPanes, DEFAULTS.splitPanes),
		paneView: pick(stored.paneView, PANE_VIEWS, DEFAULTS.paneView),
		terminalFit: pick(stored.terminalFit, TERMINAL_FITS, DEFAULTS.terminalFit),
		terminalDensity: pick(stored.terminalDensity, TERMINAL_DENSITIES, DEFAULTS.terminalDensity),
		listDetail: bool(stored.listDetail, DEFAULTS.listDetail),
		appBadge: bool(stored.appBadge, DEFAULTS.appBadge),
		messageTicks: bool(stored.messageTicks, DEFAULTS.messageTicks),
		messageTime: pick(stored.messageTime, MESSAGE_TIMES, DEFAULTS.messageTime),
		subagentStrip: pick(stored.subagentStrip, SUBAGENT_STRIPS, DEFAULTS.subagentStrip),
		drawerHome: pick(stored.drawerHome, DRAWER_HOMES, DEFAULTS.drawerHome),
		backButton: pick(stored.backButton, CHROME_WHENS, DEFAULTS.backButton),
		menuButton: pick(stored.menuButton, CHROME_WHENS, DEFAULTS.menuButton),
		logoButton: pick(stored.logoButton, CHROME_WHENS, DEFAULTS.logoButton),
		tabStrip: pick(stored.tabStrip, CHROME_WHENS, DEFAULTS.tabStrip),
		motion: pick(stored.motion, MOTIONS, DEFAULTS.motion),
		headerPull: pick(stored.headerPull, HEADER_PULLS, DEFAULTS.headerPull),
		headerModel: pick(stored.headerModel, HEADER_MODELS, DEFAULTS.headerModel),
		clockFormat: pick(stored.clockFormat, CLOCKS, DEFAULTS.clockFormat),
		showTabName: bool(stored.showTabName, DEFAULTS.showTabName),
		showBranches: bool(stored.showBranches, DEFAULTS.showBranches),
		latencyPill: bool(stored.latencyPill, DEFAULTS.latencyPill),
		smartTabLabels: bool(stored.smartTabLabels, DEFAULTS.smartTabLabels),
		showActivity: bool(stored.showActivity, DEFAULTS.showActivity),
		harnessIcons: bool(stored.harnessIcons, DEFAULTS.harnessIcons),
		syntaxHighlight: bool(stored.syntaxHighlight, DEFAULTS.syntaxHighlight),
		compactImages: bool(stored.compactImages, DEFAULTS.compactImages),
		showSuggestions: bool(stored.showSuggestions, DEFAULTS.showSuggestions),
		statusPosition: pick(stored.statusPosition, STATUS_POSITIONS, DEFAULTS.statusPosition),
		workControl: pick(stored.workControl, WORK_CONTROLS, DEFAULTS.workControl),
		// Numbers only, and only sane ones: this is read back from storage a
		// person can hand-edit, and an out-of-range index would blank the row.
		statusLine: Object.fromEntries(
			Object.entries((stored.statusLine ?? {}) as Record<string, unknown>).filter(
				([, v]) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 12
			)
		) as Record<string, number>,
		enterSends: bool(stored.enterSends, DEFAULTS.enterSends),
		dictationLang:
			typeof stored.dictationLang === 'string' && stored.dictationLang.trim()
				? stored.dictationLang.trim()
				: DEFAULTS.dictationLang,
		dictationHold: bool(stored.dictationHold, DEFAULTS.dictationHold),
		swipeAgents: bool(stored.swipeAgents, DEFAULTS.swipeAgents),
		swipeInverted: bool(stored.swipeInverted, DEFAULTS.swipeInverted),
		bubbles: bool(stored.bubbles, DEFAULTS.bubbles),
		userBubble: colour(stored.userBubble, DEFAULTS.userBubble),
		userText: colour(stored.userText, DEFAULTS.userText),
		agentBubble: colour(stored.agentBubble, DEFAULTS.agentBubble),
		agentText: colour(stored.agentText, DEFAULTS.agentText)
	};
}

/** Which theme to actually paint, given the pref and the OS setting. */
export function resolveTheme(theme: Theme, prefersDark: boolean): 'light' | 'dark' {
	if (theme === 'system') return prefersDark ? 'dark' : 'light';
	return theme;
}

function load(): Prefs {
	if (!browser) return { ...DEFAULTS };
	try {
		const raw = localStorage.getItem(KEY);
		return raw ? normalisePrefs(JSON.parse(raw)) : { ...DEFAULTS };
	} catch {
		// Private mode, blocked storage, or corrupt JSON — defaults still work.
		return { ...DEFAULTS };
	}
}

function createPrefs() {
	let current = $state<Prefs>(load());
	/** Tracked separately so `system` re-resolves when the OS flips. */
	let prefersDark = $state(false);

	function persist() {
		if (!browser) return;
		try {
			localStorage.setItem(KEY, JSON.stringify(current));
		} catch {
			// Storage unavailable — the session still honours the change.
		}
	}

	return {
		get value(): Prefs {
			return current;
		},
		get resolvedTheme(): 'light' | 'dark' {
			return resolveTheme(current.theme, prefersDark);
		},
		/** Bubble colours with the theme defaults filled in for anything unset. */
		get bubbleColours(): {
			userBubble: string;
			userText: string;
			agentBubble: string;
			agentText: string;
		} {
			const dark = resolveTheme(current.theme, prefersDark) === 'dark';
			return {
				userBubble: current.userBubble || (dark ? DEFAULT_USER.dark : DEFAULT_USER.light),
				userText: current.userText || '#ffffff',
				agentBubble: current.agentBubble || (dark ? DEFAULT_FILL.dark : DEFAULT_FILL.light),
				agentText: current.agentText || (dark ? '#e5e5e5' : '#111418')
			};
		},
		set<K extends keyof Prefs>(key: K, value: Prefs[K]) {
			current = normalisePrefs({ ...current, [key]: value });
			persist();
		},
		/**
		 * Set a bubble colour and re-seed its text colour to something readable.
		 * Picking a dark bubble should not silently leave dark text on it; the
		 * text picker is still there for anyone who wants to override.
		 */
		setBubble(who: 'user' | 'agent', background: string) {
			const bubbleKey = who === 'user' ? 'userBubble' : 'agentBubble';
			const textKey = who === 'user' ? 'userText' : 'agentText';
			current = normalisePrefs({
				...current,
				[bubbleKey]: background,
				[textKey]: readableTextOn(background)
			});
			persist();
		},
		reset<K extends keyof Prefs>(...keys: K[]) {
			const patch: Partial<Prefs> = {};
			for (const key of keys) patch[key] = DEFAULTS[key];
			current = normalisePrefs({ ...current, ...patch });
			persist();
		},
		/**
		 * Watch the OS preference so `system` follows it live, and return the
		 * teardown — a media listener that outlives the layout would keep a
		 * destroyed component's state alive.
		 */
		watchSystemTheme(): () => void {
			if (!browser) return () => {};
			const media = window.matchMedia('(prefers-color-scheme: dark)');
			prefersDark = media.matches;
			const onChange = (e: MediaQueryListEvent) => {
				prefersDark = e.matches;
			};
			media.addEventListener('change', onChange);
			return () => media.removeEventListener('change', onChange);
		}
	};
}

export const prefs = createPrefs();
