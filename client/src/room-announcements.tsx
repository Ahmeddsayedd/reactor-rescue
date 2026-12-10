import { useEffect, useRef, useState } from 'react';
import { stationIncidents } from './reactor-incidents.ts';
import type { RoomSnapshot } from './room-connection.ts';

type Message = { id: string; text: string };

export function newRoomMessages(room: RoomSnapshot, afterSequence: number, localSeatId?: string): Message[] {
  const messages = new Map<number, string>();
  for (const event of room.reactorEvents) {
    if (event.sequence <= afterSequence) continue;
    if (event.kind === 'incident-started' && event.incident) {
      const { name, effect } = stationIncidents[event.incident];
      messages.set(event.sequence, `Incident. ${name}. ${effect}`);
    }
    if (event.kind === 'critical-exposure-started') {
      messages.set(event.sequence, 'Critical heat. The reactor is taking integrity damage.');
    }
    if (event.kind === 'request-completed' && event.requestType === 'coordinated-repair') {
      messages.set(event.sequence, 'Coordinated repair complete. The mandatory objective is fulfilled.');
    }
    if (event.kind === 'request-opened' && event.requestType && event.requestingSeatId !== localSeatId) {
      const requester = event.requestingSeatId && room.crew[event.requestingSeatId]?.displayName;
      const name = event.requestType === 'coordinated-repair' ? 'Coordinated repair requested' : 'Emergency shutdown armed';
      messages.set(event.sequence, `${name}${requester ? ` by ${requester}` : ''}. A different crew seat can confirm.`);
    }
  }
  return [...messages].sort(([a], [b]) => a - b).map(([sequence, text]) => ({ id: `${room.roundId}-${sequence}`, text }));
}

export function RoomAnnouncements({ room, localSeatId }: { room?: RoomSnapshot; localSeatId?: string }) {
  const cursor = useRef<{ roundId?: string; sequence: number; terminal?: boolean }>({ sequence: 0 });
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    const roundId = room?.roundId;
    const changedRound = cursor.current.roundId !== roundId;
    if (changedRound) cursor.current = { roundId, sequence: 0 };

    if (room?.phase === 'active' && roundId) {
      const next = newRoomMessages(room, cursor.current.sequence, localSeatId);
      cursor.current.sequence = Math.max(cursor.current.sequence, ...room.reactorEvents.map(({ sequence }) => sequence));
      if (next.length || changedRound) setMessages(next);
    } else if (room?.phase === 'ended' && roundId && room.roundSummary?.roundId === roundId && !cursor.current.terminal) {
      cursor.current.terminal = true;
      const outcome = room.roundSummary.outcome.result === 'victory' ? 'Victory' : 'Defeat';
      setMessages([{ id: `${roundId}-results`, text: `${outcome}. Mission results are available.` }]);
    } else if (changedRound) {
      setMessages([]);
    }
  }, [room, localSeatId]);

  return <div className="visually-hidden" role="status" aria-atomic="true" data-room-announcements>
    {messages.map(({ id, text }) => <span key={id}>{text} </span>)}
  </div>;
}
