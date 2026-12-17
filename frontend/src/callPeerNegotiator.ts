/** A single lane for all operations on one existing native/browser peer.
 * Native setLocalDescription() generates AND applies SDP in libwebrtc.
 * No second peer, no raw SDP crossing the network; encryption belongs to caller.
 */
type Description = { type: 'offer' | 'answer'; sdp: string };
type Peer = {
  signalingState?: string;
  localDescription?: {type?: string; sdp?: string} | null;
  createOffer: (options?: Record<string, unknown>) => Promise<any>;
  createAnswer: () => Promise<any>;
  setLocalDescription: (description?: any) => Promise<void>;
  setRemoteDescription: (description: Description) => Promise<void>;
  addIceCandidate: (candidate: any) => Promise<void>;
  restartIce?: () => void;
  close: () => void;
};

export class CallPeerNegotiator {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private pending = 0;
  private phase: 'stable' | 'have-local-offer' | 'have-remote-offer' = 'stable';
  get state() { return this.closed ? 'closed' : this.phase; }
  private static readonly MAX_PENDING = 256;

  private readonly peer: Peer;
  private readonly native: boolean;
  constructor(peer: Peer, native: boolean) { this.peer = peer; this.native = native; }

  private assertLive() {
    if (this.closed || this.peer.signalingState === 'closed') throw new Error('Call peer closed');
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Call peer closed'));
    if (this.pending >= CallPeerNegotiator.MAX_PENDING) return Promise.reject(new Error('Call peer queue full'));
    this.pending++;
    const work = this.tail.then(async () => {
      this.assertLive();
      const result = await operation();
      this.assertLive();
      return result;
    });
    this.tail = work.catch(() => {}).finally(() => { this.pending--; });
    return work;
  }

  private committed(type: Description['type']): Description {
    this.assertLive();
    const description = this.peer.localDescription;
    if (description?.type !== type || typeof description.sdp !== 'string' || !description.sdp) {
      throw new Error('Native peer did not commit expected local SDP');
    }
    return { type, sdp: description.sdp };
  }

  local(type: Description['type'], restart = false): Promise<Description> {
    return this.run(async () => {
      const pc = this.peer;
      if (restart && type !== 'offer') throw new Error('ICE restart requires offer');
      // Retry the same committed offer after a transport failure, never generate a second one.
      if (type === 'offer' && !restart && this.phase === 'have-local-offer') return this.committed('offer');
      const expectedState = type === 'offer' ? 'stable' : 'have-remote-offer';
      if (this.phase !== expectedState) throw new Error('Unexpected peer signaling state');
      try {
        if (this.native) {
          if (restart) {
            if (!pc.restartIce) throw new Error('Native ICE restart unavailable');
            pc.restartIce();
          }
          // RN WebRTC 124.0.8 forwards undefined as null to native setLocalDescription.
          // libwebrtc chooses the offer/answer from its own signaling state.
          await pc.setLocalDescription();
        } else {
          const description = type === 'offer'
            ? await pc.createOffer({ offerToReceiveAudio: true, ...(restart ? {iceRestart: true} : {}) })
            : await pc.createAnswer();
          this.assertLive();
          await pc.setLocalDescription(description);
        }
        const result = this.committed(type);
        this.phase = type === 'offer' ? 'have-local-offer' : 'stable';
        return result;
      } catch (error) {
        // A rejected SDP operation may already have mutated native state.
        // Fail closed rather than attempting an implicit offer in unknown state.
        try { this.close(); } catch {}
        throw error;
      }
    });
  }

  remote(description: Description): Promise<void> {
    return this.run(async () => {
      if (!description.sdp || description.sdp.length > 128_000) throw new Error('Invalid remote SDP');
      const state = description.type === 'offer' ? 'stable' : 'have-local-offer';
      if (this.phase !== state) throw new Error('Unexpected remote SDP state');
      try {
        await this.peer.setRemoteDescription(description);
        this.assertLive();
        this.phase = description.type === 'offer' ? 'have-remote-offer' : 'stable';
      } catch (error) {
        try { this.close(); } catch {}
        throw error;
      }
    });
  }

  ice(candidate: any): Promise<void> {
    return this.run(async () => {
      if (!candidate || typeof candidate.candidate !== 'string' || !candidate.candidate ||
          candidate.candidate.length > 4096) throw new Error('Invalid ICE candidate');
      await this.peer.addIceCandidate(candidate);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // Do not wait for an in-flight native callback to stop the peer.
    this.peer.close();
  }
}
