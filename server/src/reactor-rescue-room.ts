import { randomUUID } from 'node:crypto';
import { ClientState, CloseCode, matchMaker, Room, ServerError, type Client, type Delayed } from '@colyseus/core';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE,
  DEFAULT_CREW_SIZE, DISCONNECTED_SEAT_GRACE_MS, IDENTITY_CLAIM_MATCHMAKE_CODE, INVALID_CAPACITY_MATCHMAKE_CODE, ROOM_FULL_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, PLAYER_ROLES, PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, YOUR_SEAT_MESSAGE,
  type ActionAcknowledgement, type ActionRejectionCode, type BotSeatOrigin, type PlayerRole, type RoundOutcome,
  type RoundSummary,
} from '../../shared/src/multiplayer.ts';
import { hasIdentityClaim, isActionId, isPlayerRole, isRecord } from './action-validation.ts';
import { decideBotAction } from './bot-decision.ts';
import { validateDisplayName } from './display-name.ts';
import { recordReactorEvent, recordReactorTransitions } from './reactor-events.ts';
import {
  advanceReactorTick, armEmergencyShutdown, confirmCoordinatedRepair, confirmEmergencyShutdown,
  coolReactor, evaluateRoundOutcome, initialReactorReadings, initializeReactorSimulation, repairReactor,
  requestCoordinatedRepair, routeReactorPower,
} from './reactor-simulation.ts';
import type { RoomCodes } from './room-codes.ts';
import { CooperationRequestState, createRoundSummaryState, CrewSeatState, SynchronizedRoomState } from './room-state.ts';
import { dispatchRoundAction, type RoundActionSource } from './round-action-dispatcher.ts';
import { captureRoundCrew, createRoundSummary } from './round-summary.ts';
import { ACTION_BURST, ACTION_REJECTION_INTERVAL_MS, ACTIONS_PER_SECOND, MAX_PENDING_LOBBY_ACTIONS, MAX_ROOM_MESSAGES_PER_SECOND, TokenBucket } from './traffic-limits.ts';

const BOT_DECISION_INTERVAL_TICKS = 2;
export const LOBBY_EXPIRATION_MS = 60_000;
export { DISCONNECTED_SEAT_GRACE_MS } from '../../shared/src/multiplayer.ts';

export function isRecoverableDisconnect(code: number) {
  return code === CloseCode.NORMAL_CLOSURE || code === CloseCode.GOING_AWAY
    || code === CloseCode.NO_STATUS_RECEIVED || code === CloseCode.ABNORMAL_CLOSURE
    || code === CloseCode.MAY_TRY_RECONNECT;
}

function isCrewSize(value: unknown) {
  return value === 2 || value === 3 || value === 4;
}

export class ReactorRescueRoom extends Room<{ state: SynchronizedRoomState }> {
  readonly #roomCodes: RoomCodes;
  readonly #trafficNow: () => number;
  readonly #seatsBySession = new Map<string, string>();
  readonly #actionGenerations = new Map<Client, string>();
  readonly #actionTraffic = new Map<string, {
    bucket: TokenBucket; nextRejection: number; pending: number; closing: boolean;
  }>();
  readonly #disconnectedSeats = new Map<string, {
    deadline: number;
    reservation: ReturnType<ReactorRescueRoom['allowReconnection']>;
  }>();
  #nextJoinOrder = 1;
  #code?: string;
  #lobbyDeadline?: number;
  #roundTimer?: Delayed;
  #simulation?: ReturnType<typeof initializeReactorSimulation>;
  #roundCrew: RoundSummary['crew'] = [];
  #roundSummary?: RoundSummary;
  #disposing = false;
  #disconnecting?: Promise<void>;

  constructor(roomCodes: RoomCodes, trafficNow = () => performance.now()) {
    super();
    this.#roomCodes = roomCodes;
    this.#trafficNow = trafficNow;
  }

  static async onAuth(_token: string, options: unknown) {
    if (!isRecord(options) || options.protocolVersion !== MULTIPLAYER_PROTOCOL_VERSION) {
      throw new ServerError(PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, 'protocol-incompatible');
    }
    if (hasIdentityClaim(options) || Object.hasOwn(options, 'botSeatId')) {
      throw new ServerError(IDENTITY_CLAIM_MATCHMAKE_CODE, 'identity-claim-not-allowed');
    }
    if (!Object.keys(options).every((key) => key === 'protocolVersion' || key === 'crewSize' || key === 'includeSeatId')
      || (Object.hasOwn(options, 'includeSeatId') && typeof options.includeSeatId !== 'boolean')) {
      throw new ServerError(400, 'invalid-payload');
    }
    if (Object.hasOwn(options, 'crewSize') && !isCrewSize(options.crewSize)) {
      throw new ServerError(INVALID_CAPACITY_MATCHMAKE_CODE, 'invalid-capacity');
    }
    return true;
  }

  onCreate(options: { crewSize?: unknown }) {
    const crewSize = options.crewSize === undefined ? DEFAULT_CREW_SIZE : options.crewSize;
    if (!isCrewSize(crewSize)) throw new ServerError(INVALID_CAPACITY_MATCHMAKE_CODE, 'invalid-capacity');

    this.maxClients = crewSize;
    this.maxMessagesPerSecond = MAX_ROOM_MESSAGES_PER_SECOND;
    const state = new SynchronizedRoomState({ crewSize });
    this.setState(state);
    this.#code = this.#roomCodes.assign(this.roomId);
    state.roomCode = this.#code;
    this.autoDispose = false;
    this.#lobbyDeadline = performance.now() + LOBBY_EXPIRATION_MS;
    this.onMessage<unknown>(ACTION_MESSAGE, (client, message) => this.#handleAction(client, message));
  }

  #isLobbyExpired() {
    return this.state.phase === 'lobby' && this.#lobbyDeadline !== undefined
      && performance.now() >= this.#lobbyDeadline;
  }

  expireLobbyIfDue() {
    if (this.#disposing) return false;
    this.expireDisconnectedSeats();
    if (!this.#code || !this.#isLobbyExpired()) return false;
    void this.disconnect();
    return true;
  }

  #checkLobbyAdmission() {
    if (!this.#code || this.state.phase !== 'lobby' || this.#isLobbyExpired()) {
      throw new ServerError(ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, 'admission-unavailable');
    }
  }

  checkAdmission() {
    this.expireDisconnectedSeats();
    this.#checkLobbyAdmission();
    if (this.hasReachedMaxClients()) throw new ServerError(ROOM_FULL_MATCHMAKE_CODE, 'room-full');
    if (this.locked) throw new ServerError(ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, 'admission-unavailable');
  }

  isLobbyReady() {
    if (this.state.phase !== 'lobby') return false;
    const humans = [...this.state.crew.values()].filter((seat) => !seat.isBot);
    return humans.length > 0 && humans.every((seat) => seat.connected && isPlayerRole(seat.role) && seat.ready);
  }

  onBeforePatch() {
    this.expireLobbyIfDue();
    if (!this.#disposing) this.state.lobbyReady = this.isLobbyReady();
  }

  isHost(client: Client) {
    const seatId = this.#connectedHumanSeatId(client);
    return seatId !== undefined && seatId === this.state.hostSeatId && this.clients.includes(client);
  }

  #connectedHumanSeatId(client: Client) {
    if (this.#disposing || !this.#actionGenerations.has(client)) return;
    const seatId = this.#seatsBySession.get(client.sessionId);
    const seat = seatId && this.state.crew.get(seatId);
    return seat && seat.connected && !seat.isBot ? seatId : undefined;
  }

  #bindActionGeneration(client: Client) {
    const generation = randomUUID();
    this.#actionGenerations.set(client, generation);
    client.send(ACTION_GENERATION_MESSAGE, generation);
  }

  #selectHost() {
    let nextHost: string | undefined;
    let earliestOrder = Number.POSITIVE_INFINITY;
    for (const client of this.clients) {
      const seatId = this.#connectedHumanSeatId(client);
      const order = seatId ? this.state.crew.get(seatId)?.joinOrder : undefined;
      if (order !== undefined && order < earliestOrder) {
        earliestOrder = order;
        nextHost = seatId;
      }
    }
    this.state.hostSeatId = nextHost;
  }

  onJoin(client: Client, options: unknown) {
    // The lobby may launch or expire while a reservation is outstanding.
    this.expireDisconnectedSeats();
    this.#checkLobbyAdmission();
    if (this.#disconnectedSeats.has(client.sessionId)) {
      throw new ServerError(ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, 'admission-unavailable');
    }
    if (this.#seatsBySession.has(client.sessionId)) return;
    client.reconnectionToken = randomUUID();
    const seatId = randomUUID();
    const joinOrder = this.#nextJoinOrder++;
    const player = new CrewSeatState({
      playerId: randomUUID(), displayName: `Player ${joinOrder}`, connected: true, joinOrder,
    });
    this.#seatsBySession.set(client.sessionId, seatId);
    this.#actionTraffic.set(client.sessionId, {
      bucket: new TokenBucket(ACTION_BURST, ACTIONS_PER_SECOND, this.#trafficNow()),
      nextRejection: 0, pending: 0, closing: false,
    });
    this.#lobbyDeadline = undefined;
    this.state.crew.set(seatId, player);
    this.#bindActionGeneration(client);
    this.state.lobbyReady = false;
    if (this.state.hostSeatId === undefined) this.#selectHost();
    if (isRecord(options) && options.includeSeatId === true) client.send(YOUR_SEAT_MESSAGE, seatId);
  }

  onLeave(client: Client, code: number) {
    const { sessionId } = client;
    const seatId = this.#connectedHumanSeatId(client);
    if (!seatId) return;
    this.#actionGenerations.delete(client);
    if (!isRecoverableDisconnect(code)) {
      this.#releaseHumanSeat(sessionId, seatId, performance.now());
      return;
    }

    const seat = this.state.crew.get(seatId)!;
    seat.connected = false;
    if (this.state.phase === 'lobby') seat.ready = false;
    const deadline = performance.now() + DISCONNECTED_SEAT_GRACE_MS;
    const reservation = this.allowReconnection(client, DISCONNECTED_SEAT_GRACE_MS / 1_000);
    if (!super.hasReservedSeat(sessionId, client.reconnectionToken)) {
      // Connections that closed before acknowledging the join have no resumable session.
      void reservation.catch(() => {});
      this.#releaseHumanSeat(sessionId, seatId, performance.now());
      return;
    }
    this.#disconnectedSeats.set(sessionId, { deadline, reservation });
    void reservation.catch(() => this.expireDisconnectedSeats());
    this.autoDispose = false;
  }

  override hasReservedSeat(sessionId: string, token?: string) {
    if (this.#disposing) return false;
    if (token) {
      const hold = this.#disconnectedSeats.get(sessionId);
      if (!hold || performance.now() >= hold.deadline) return false;
    }
    return super.hasReservedSeat(sessionId, token);
  }

  // Disable Colyseus's HTTP reconnect flow, which supports live-session
  // replacement and expects clients to forward the token in the URL.
  override checkReconnectionToken(): never {
    throw new ServerError(403, 'reconnection-unavailable');
  }

  onReconnect(client: Client) {
    const hold = this.#disconnectedSeats.get(client.sessionId);
    const seatId = this.#seatsBySession.get(client.sessionId);
    const seat = seatId === undefined ? undefined : this.state.crew.get(seatId);
    if (this.#disposing || !hold || performance.now() >= hold.deadline || !seat || seat.connected || seat.isBot) {
      this.expireDisconnectedSeats();
      throw new ServerError(CloseCode.FAILED_TO_RECONNECT, 'reconnection-unavailable');
    }
    this.#disconnectedSeats.delete(client.sessionId);
    client.reconnectionToken = randomUUID();
    seat.connected = true;
    this.#bindActionGeneration(client);
    if (this.state.hostSeatId === undefined) this.#selectHost();
    this.autoDispose = this.state.phase !== 'lobby' && this.#disconnectedSeats.size === 0;
    client.send(YOUR_SEAT_MESSAGE, seatId);
  }

  #releaseHumanSeat(sessionId: string, seatId: string, departedAt: number) {
    if (!this.#seatsBySession.delete(sessionId)) return;
    this.#actionTraffic.delete(sessionId);
    this.#simulation?.acknowledgementsBySeat.delete(seatId);
    const seat = this.state.crew.get(seatId);
    const humansRemain = this.#seatsBySession.size > 0;
    if (this.state.phase === 'active' && humansRemain && seat && isPlayerRole(seat.role)) {
      // Keep the seat key and its cooldowns and cooperation references. Only
      // the controller changes, after its private session mapping is revoked.
      seat.connected = false;
      seat.isBot = true;
      seat.botOrigin = 'takeover';
      seat.playerId = randomUUID();
      seat.displayName = `Bot ${seat.joinOrder}`;
    } else {
      this.state.crew.delete(seatId);
    }
    if (this.state.hostSeatId === seatId) this.#selectHost();
    if (humansRemain || !this.#code) return;
    if (this.state.phase === 'lobby') {
      this.#lobbyDeadline = departedAt + LOBBY_EXPIRATION_MS;
    } else {
      void this.disconnect();
    }
  }

  expireDisconnectedSeats() {
    if (this.#disposing) return;
    const now = performance.now();
    for (const [sessionId, { deadline, reservation }] of this.#disconnectedSeats) {
      if (now < deadline) continue;
      this.#disconnectedSeats.delete(sessionId);
      reservation.reject(false);
      const seatId = this.#seatsBySession.get(sessionId);
      if (seatId) this.#releaseHumanSeat(sessionId, seatId, deadline);
    }
    if (!this.#disposing && this.state.phase !== 'lobby' && this.#disconnectedSeats.size === 0) this.autoDispose = true;
  }

  async #handleAction(client: Client, message: unknown) {
    if (this.#disposing || client.state !== ClientState.JOINED || !this.#actionGenerations.has(client)) return;
    const traffic = this.#actionTraffic.get(client.sessionId);
    if (!traffic || traffic.closing) return;
    const now = this.#trafficNow();
    const allowed = traffic.bucket.take(now);
    if (!isRecord(message) || !isActionId(message.requestId)) return;
    const { requestId, scope, roundId } = message;
    const identity = scope === 'lobby' ? { scope, requestId } as const
      : scope === 'round' && isActionId(roundId) ? { scope, requestId, roundId } as const : undefined;
    if (!identity) return;
    if (!allowed || (scope === 'lobby' && traffic.pending >= MAX_PENDING_LOBBY_ACTIONS)) {
      if (now < traffic.nextRejection) {
        traffic.closing = true;
        client.leave(CloseCode.WITH_ERROR);
        return;
      }
      traffic.nextRejection = now + ACTION_REJECTION_INTERVAL_MS;
      client.send(ACTION_ACKNOWLEDGEMENT_MESSAGE, {
        ...identity, result: 'rejected', code: 'rate-limited',
      } satisfies ActionAcknowledgement);
      return;
    }
    if (identity.scope === 'round') {
      const seatId = this.clients.includes(client) ? this.#connectedHumanSeatId(client) : undefined;
      const actionGeneration = this.#actionGenerations.get(client);
      const rejection = this.#dispatchRoundAction(
        seatId && actionGeneration ? { kind: 'human', seatId, actionGeneration } : undefined, message,
      );
      const reply: ActionAcknowledgement = rejection
        ? { ...identity, result: 'rejected', code: rejection }
        : { ...identity, result: 'accepted' };
      client.send(ACTION_ACKNOWLEDGEMENT_MESSAGE, reply);
      return;
    }
    traffic.pending++;
    try {
      this.expireDisconnectedSeats();
      const code = await this.#applyLobbyAction(client, message);
      if (this.#disposing || traffic.closing || !this.#actionGenerations.has(client)) return;
      const acknowledgement: ActionAcknowledgement = code
        ? { ...identity, result: 'rejected', code }
        : { ...identity, result: 'accepted' };
      client.send(ACTION_ACKNOWLEDGEMENT_MESSAGE, acknowledgement);
    } finally {
      traffic.pending--;
    }
  }

  #dispatchRoundAction(source: RoundActionSource | undefined, payload: unknown) {
    const simulation = this.#simulation;
    const rejection = dispatchRoundAction(this.state, source, payload, simulation?.acknowledgementsBySeat, simulation && {
      cool: ({ seatId, role }) => coolReactor(simulation, seatId, role),
      'route-power': ({ seatId, role }) => routeReactorPower(simulation, seatId, role),
      repair: ({ seatId, role }) => repairReactor(simulation, seatId, role),
      // Only one request can open per round tick, so the round ID and tick uniquely identify it.
      'request-coordinated-repair': ({ seatId, role, action }) =>
        requestCoordinatedRepair(simulation, seatId, role, `${action.roundId}:${simulation.readings.elapsedTicks}`),
      'confirm-coordinated-repair': ({ seatId, action: { intent } }) =>
        intent.kind === 'confirm-coordinated-repair'
          ? confirmCoordinatedRepair(simulation, seatId, intent.cooperationRequestId)
          : 'invalid-payload',
      'arm-emergency-shutdown': ({ seatId, role, action }) =>
        armEmergencyShutdown(simulation, seatId, role, `${action.roundId}:shutdown:${simulation.readings.elapsedTicks}`),
      'confirm-emergency-shutdown': ({ seatId, action: { intent } }) =>
        intent.kind === 'confirm-emergency-shutdown'
          ? confirmEmergencyShutdown(simulation, seatId, intent.cooperationRequestId)
          : 'invalid-payload',
    });
    if (!rejection && simulation) {
      recordReactorTransitions(this.state, simulation);
      this.state.temperature = simulation.readings.temperature;
      this.state.energy = simulation.readings.energy;
      this.state.integrity = simulation.readings.integrity;
      this.#publishCooperation(simulation);
      if (source) {
        const seat = this.state.crew.get(source.seatId);
        for (const [kind, tick] of simulation.cooldownsBySeat.get(source.seatId) ?? []) {
          seat?.actionEligibleTicks.set(kind, tick);
        }
      }
    }
    return rejection;
  }

  #publishCooperation({ cooperation, shutdown }: ReturnType<typeof initializeReactorSimulation>) {
    this.state.cooperationComplete = cooperation.complete;
    if (this.state.coordinatedRepairRequest?.id !== cooperation.request?.id) {
      this.state.coordinatedRepairRequest = cooperation.request ? new CooperationRequestState(cooperation.request) : undefined;
    }
    this.state.emergencyShutdownUsed = shutdown.used;
    if (this.state.emergencyShutdownRequest?.id !== shutdown.request?.id) {
      this.state.emergencyShutdownRequest = shutdown.request ? new CooperationRequestState(shutdown.request) : undefined;
    }
  }

  async #applyLobbyAction(client: Client, message: Record<string, unknown>): Promise<ActionRejectionCode | undefined> {
    const { intent } = message;
    if (hasIdentityClaim(message) || (isRecord(intent) && hasIdentityClaim(intent))) return 'identity-claim-not-allowed';
    if (!isRecord(intent) || !Object.keys(message).every((key) => key === 'scope' || key === 'requestId' || key === 'intent')) {
      return 'invalid-payload';
    }
    if (intent.kind === 'replay') {
      if (Object.keys(intent).length !== 2 || !isActionId(intent.roundId)) return 'invalid-payload';
      return this.#replayRound(client, intent.roundId);
    }
    if (this.state.phase !== 'lobby') return 'wrong-phase';
    const seatId = this.clients.includes(client) ? this.#connectedHumanSeatId(client) : undefined;
    const seat = seatId && this.state.crew.get(seatId);
    if (!seatId || !seat) return 'seat-not-eligible';

    switch (intent.kind) {
      case 'add-bot':
        if (Object.keys(intent).length !== 1) return 'invalid-payload';
        return this.#addLobbyBot(client);
      case 'remove-bot':
        if (Object.keys(intent).length !== 2 || !isActionId(intent.botSeatId)) return 'invalid-payload';
        return this.#removeLobbyBot(client, intent.botSeatId);
      case 'set-display-name': {
        if (!Object.keys(intent).every((key) => key === 'kind' || key === 'displayName')) return 'invalid-payload';
        const name = validateDisplayName(intent.displayName);
        if (name.code) return name.code;
        seat.displayName = name.displayName;
        return;
      }
      case 'set-crew-size':
        if (!Object.keys(intent).every((key) => key === 'kind' || key === 'crewSize')) return 'invalid-payload';
        return this.#setCrewSize(client, intent.crewSize);
      case 'select-role': {
        if (!Object.keys(intent).every((key) => key === 'kind' || key === 'role')) return 'invalid-payload';
        const { role } = intent;
        if (!isPlayerRole(role)) return 'invalid-role';
        if (seat.role === role) return;
        if ([...this.state.crew.values()].some((occupied) => occupied.role === role)) return 'role-unavailable';
        seat.role = role;
        seat.ready = false;
        return;
      }
      case 'set-ready': {
        if (!Object.keys(intent).every((key) => key === 'kind' || key === 'ready') || typeof intent.ready !== 'boolean') {
          return 'invalid-payload';
        }
        if (!seat.connected || seat.isBot) return 'seat-not-eligible';
        if (intent.ready && !isPlayerRole(seat.role)) return 'role-required';
        seat.ready = intent.ready;
        return;
      }
      case 'launch-round':
        if (!Object.keys(intent).every((key) => key === 'kind')) return 'invalid-payload';
        return this.#launchRound(client);
      default:
        return 'invalid-payload';
    }
  }

  #addBotSeat(role: PlayerRole, botOrigin: BotSeatOrigin) {
    const joinOrder = this.#nextJoinOrder++;
    this.state.crew.set(randomUUID(), new CrewSeatState({
      playerId: randomUUID(), displayName: `Bot ${joinOrder}`, role, isBot: true, ready: true, joinOrder, botOrigin,
    }));
  }

  #botCount() {
    return [...this.state.crew.values()].filter((seat) => seat.isBot).length;
  }

  #humanCapacity(crewSize = this.state.crewSize) {
    // Colyseus already counts reconnection reservations toward the human limit.
    return crewSize - this.#botCount();
  }

  #updateHumanCapacity() {
    return this.setMatchmaking({ maxClients: this.#humanCapacity() });
  }

  async #addLobbyBot(client: Client): Promise<ActionRejectionCode | undefined> {
    if (!this.isHost(client)) return 'host-required';
    // Colyseus counts connected humans and unconsumed reservations against the current human limit.
    if (this.hasReachedMaxClients() || this.state.crew.size >= this.state.crewSize) return 'room-full';
    const assigned = new Set([...this.state.crew.values()].map((seat) => seat.role));
    const role = PLAYER_ROLES.find((candidate) => !assigned.has(candidate));
    if (!role) return 'role-unavailable';
    this.#addBotSeat(role, 'lobby');
    await this.#updateHumanCapacity();
  }

  async #removeLobbyBot(client: Client, seatId: string): Promise<ActionRejectionCode | undefined> {
    if (!this.isHost(client)) return 'host-required';
    if (!this.state.crew.get(seatId)?.isBot) return 'bot-not-found';
    this.state.crew.delete(seatId);
    await this.#updateHumanCapacity();
  }

  #launchRound(client: Client): ActionRejectionCode | undefined {
    if (!this.isHost(client)) return 'host-required';
    if (!this.isLobbyReady()) return 'lobby-not-ready';
    const { crewSize, crew } = this.state;
    if (!isCrewSize(crewSize)) return 'invalid-capacity';
    if (crew.size > crewSize) return 'capacity-below-occupancy';

    const specialties = new Set<PlayerRole>();
    for (const seat of crew.values()) {
      if (seat.role === undefined) return 'role-required';
      if (!isPlayerRole(seat.role)) return 'invalid-role';
      if (specialties.has(seat.role)) return 'role-unavailable';
      specialties.add(seat.role);
    }

    // Keep validation and the phase change synchronous. The phase gates both launch and admission.
    const simulation = initializeReactorSimulation();
    const vacancies = crewSize - crew.size;
    for (const role of PLAYER_ROLES.filter((candidate) => !specialties.has(candidate)).slice(0, vacancies)) {
      this.#addBotSeat(role, 'launch-fill');
    }
    this.#simulation = simulation;
    this.#roundCrew = captureRoundCrew(crew);
    this.#roundSummary = undefined;
    this.state.roundSummary = undefined;
    const roundId = randomUUID();
    this.state.roundId = roundId;
    this.#resetRoundTelemetry();
    recordReactorEvent(this.state, simulation.readings.elapsedTicks, { kind: 'round-started' });
    this.state.lobbyReady = false;
    this.state.phase = 'active';
    this.autoDispose = true;
    this.#roundTimer = this.clock.setInterval(() => this.#advanceRound(roundId), 1_000);
  }

  #replayRound(client: Client, roundId: string): ActionRejectionCode | undefined {
    if (!this.isHost(client)) return 'host-required';
    if (this.state.phase !== 'ended') return 'wrong-phase';
    if (roundId !== this.state.roundId) return 'wrong-round';

    this.#stopRoundTimer();
    this.#simulation = undefined;
    this.#roundCrew = [];
    for (const [seatId, seat] of this.state.crew) {
      if (seat.isBot && seat.botOrigin !== 'lobby') this.state.crew.delete(seatId);
      else if (!seat.isBot) seat.ready = false;
    }
    this.state.roundId = undefined;
    this.#resetRoundTelemetry();
    this.state.lobbyReady = false;
    this.state.phase = 'lobby';
    this.autoDispose = false;
    void this.#updateHumanCapacity();
  }

  #resetRoundTelemetry() {
    Object.assign(this.state, initialReactorReadings);
    this.state.activeIncident = undefined;
    this.state.incidentExpirationTick = undefined;
    this.state.outcome = undefined;
    this.state.outcomeReason = undefined;
    this.state.finalScore = undefined;
    this.state.criticalExposureTicks = 0;
    this.state.cooperationComplete = false;
    this.state.coordinatedRepairRequest = undefined;
    this.state.emergencyShutdownUsed = false;
    this.state.emergencyShutdownRequest = undefined;
    this.state.reactorEvents.clear();
    for (const seat of this.state.crew.values()) seat.actionEligibleTicks.clear();
  }

  #advanceRound(roundId: string) {
    if (this.#disposing || roundId !== this.state.roundId) return;
    this.expireDisconnectedSeats();
    const simulation = this.#simulation;
    if (!simulation || !this.#roundTimer || this.state.phase !== 'active') {
      this.#stopRoundTimer();
      return;
    }

    advanceReactorTick(simulation);
    const outcome = evaluateRoundOutcome(simulation);
    recordReactorTransitions(this.state, simulation, outcome);
    Object.assign(this.state, simulation.readings);
    this.state.criticalExposureTicks = simulation.criticalExposureTicks;
    if (outcome) {
      this.#finishRound(simulation, outcome);
      return;
    }
    this.state.activeIncident = simulation.activeIncident?.kind;
    this.state.incidentExpirationTick = simulation.activeIncident?.expirationTick;
    this.#publishCooperation(simulation);
    this.#runBotDecisions(simulation);
  }

  #runBotDecisions(simulation: ReturnType<typeof initializeReactorSimulation>) {
    const { roundId, crew } = this.state;
    const { elapsedTicks, durationTicks } = simulation.readings;
    if (!roundId || elapsedTicks >= durationTicks || elapsedTicks % BOT_DECISION_INTERVAL_TICKS !== 0) return;

    const bots = [...crew.entries()]
      .filter(([, seat]) => seat.isBot)
      .sort(([, first], [, second]) => (first.joinOrder ?? 0) - (second.joinOrder ?? 0));
    for (const [seatId] of bots) {
      if (this.state.phase !== 'active') return;
      const requestId = `bot:${roundId}:${seatId}:${elapsedTicks}`;
      const decision = decideBotAction(this.state, simulation, seatId, requestId);
      if (!decision || this.#dispatchRoundAction({ kind: 'bot', seatId }, decision.action)) continue;
      const outcome = evaluateRoundOutcome(simulation);
      if (outcome) {
        recordReactorTransitions(this.state, simulation, outcome);
        this.#finishRound(simulation, outcome);
        return;
      }
    }
  }

  #finishRound(simulation: ReturnType<typeof initializeReactorSimulation>, outcome: RoundOutcome) {
    const { roundId } = this.state;
    if (this.state.phase !== 'active' || !roundId || this.#roundSummary) return;
    const summary = createRoundSummary(roundId, {
      outcome,
      elapsedTicks: simulation.readings.elapsedTicks,
      finalResources: simulation.readings,
      cooperationComplete: simulation.cooperation.complete,
    }, this.#roundCrew);
    this.#roundSummary = summary;
    this.state.roundSummary = createRoundSummaryState(summary);
    this.state.finalScore = summary.finalScore;
    this.state.phase = 'ended';
    this.state.outcome = outcome.result;
    this.state.outcomeReason = outcome.reason;
    simulation.cooperation.request = null;
    simulation.shutdown.request = null;
    simulation.activeIncident = undefined;
    simulation.queuedActions.length = 0;
    simulation.acknowledgementsBySeat.clear();
    this.state.activeIncident = undefined;
    this.state.incidentExpirationTick = undefined;
    this.#publishCooperation(simulation);
    this.#stopRoundTimer();
  }

  #stopRoundTimer() {
    this.#roundTimer?.clear();
    this.#roundTimer = undefined;
  }

  async #setCrewSize(client: Client, crewSize: unknown): Promise<ActionRejectionCode | undefined> {
    if (!this.isHost(client)) return 'host-required';
    if (!isCrewSize(crewSize)) return 'invalid-capacity';

    // The local matchmaking listing counts live clients and in-flight reservations.
    const listing = await matchMaker.driver.findOne({ roomId: this.roomId });
    if (!listing || !this.isHost(client) || this.#actionTraffic.get(client.sessionId)?.closing) return 'host-required';
    if (this.state.phase !== 'lobby') return 'wrong-phase';
    const humanCapacity = this.#humanCapacity(crewSize);
    if (humanCapacity < listing.clients || crewSize < this.state.crew.size) return 'capacity-below-occupancy';

    this.state.crewSize = crewSize;
    await this.setMatchmaking({ maxClients: humanCapacity });
  }

  #releaseRoomCode() {
    if (!this.#code) return;
    this.#roomCodes.release(this.#code);
    this.#code = undefined;
  }

  #beginDisposal() {
    this.#disposing = true;
    this.#stopRoundTimer();
    this.#lobbyDeadline = undefined;
    this.#releaseRoomCode();
  }

  override disconnect(closeCode?: number): Promise<void> {
    if (this.#disconnecting) return this.#disconnecting;
    if (this.#disposing) return Promise.resolve();
    this.#beginDisposal();
    return this.#disconnecting = super.disconnect(closeCode);
  }

  onDispose() {
    this.#beginDisposal();
    this.#simulation = undefined;
    this.#roundCrew = [];
    this.#roundSummary = undefined;
    this.#seatsBySession.clear();
    this.#actionGenerations.clear();
    this.#actionTraffic.clear();
    for (const { reservation } of this.#disconnectedSeats.values()) reservation.reject(false);
    this.#disconnectedSeats.clear();
  }
}
