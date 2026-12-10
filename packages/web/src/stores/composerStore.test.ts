import { describe, it, expect, beforeEach, vi } from 'vitest';
import { draftStorage, useComposerStore } from './composerStore';

// The origin lookup pulls in the whole space store (audio, websockets); the
// composer only needs the origin a channel is served from.
vi.mock('./spaceStore', () => ({ getChannelOrigin: () => '' }));

describe('composerStore', () => {
  beforeEach(() => useComposerStore.setState({ states: new Map() }));

  it('starts empty for unseen channels', () => {
    expect(useComposerStore.getState().get('ch-1')).toEqual({ draftText: '', replyTo: null, stagedTransferIds: [] });
  });

  it('attaches a transferId to the per-channel staged list', () => {
    useComposerStore.getState().attach('ch-1', 't-1');
    expect(useComposerStore.getState().get('ch-1').stagedTransferIds).toEqual(['t-1']);
  });

  it('removes a staged transferId', () => {
    useComposerStore.getState().attach('ch-1', 't-1');
    useComposerStore.getState().attach('ch-1', 't-2');
    useComposerStore.getState().removeStaged('ch-1', 't-1');
    expect(useComposerStore.getState().get('ch-1').stagedTransferIds).toEqual(['t-2']);
  });

  it('clear empties draft + replyTo + staged', () => {
    useComposerStore.getState().attach('ch-1', 't-1');
    useComposerStore.getState().setDraft('ch-1', 'hi');
    useComposerStore.getState().setReplyTo('ch-1', { id: 'm', userId: 'u', content: 'x' });
    useComposerStore.getState().clear('ch-1');
    expect(useComposerStore.getState().get('ch-1')).toEqual({ draftText: '', replyTo: null, stagedTransferIds: [] });
  });

  it('attach is idempotent for the same transferId', () => {
    useComposerStore.getState().attach('ch-1', 't-1');
    useComposerStore.getState().attach('ch-1', 't-1');
    expect(useComposerStore.getState().get('ch-1').stagedTransferIds).toEqual(['t-1']);
  });
});

describe('composerStore draft persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerStore.setState({ states: new Map(), draftUserKey: null });
  });

  it('saves a draft for the bound user and restores it into an empty composer', () => {
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().setDraft('ch-1', 'unsent');
    draftStorage.flush();
    useComposerStore.setState({ states: new Map() });
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('unsent');
  });

  it('does not save while no user is bound', () => {
    useComposerStore.getState().setDraft('ch-1', 'anon');
    draftStorage.flush();
    expect(Object.keys(localStorage).some((k) => k.startsWith('backspace_drafts'))).toBe(false);
  });

  it('does not overwrite text already in the composer', () => {
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().setDraft('ch-1', 'saved');
    draftStorage.flush();
    useComposerStore.setState({ states: new Map([['ch-1', { draftText: 'typing', replyTo: null, stagedTransferIds: [] }]]) });
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('typing');
  });

  it('removes the saved draft when the composer is cleared by a send', () => {
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().setDraft('ch-1', 'sent');
    useComposerStore.getState().clear('ch-1');
    useComposerStore.setState({ states: new Map() });
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('');
  });

  it('does not show another account the draft', () => {
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().setDraft('ch-1', 'ana only');
    useComposerStore.getState().reset();
    useComposerStore.getState().bindDraftUser('bia@home');
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('');
    useComposerStore.getState().reset();
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('ana only');
  });

  it('forgetDrafts removes the bound user drafts', () => {
    useComposerStore.getState().bindDraftUser('ana@home');
    useComposerStore.getState().setDraft('ch-1', 'gone');
    draftStorage.flush();
    useComposerStore.getState().forgetDrafts();
    useComposerStore.setState({ states: new Map() });
    useComposerStore.getState().restoreDraft('ch-1');
    expect(useComposerStore.getState().get('ch-1').draftText).toBe('');
  });
});
