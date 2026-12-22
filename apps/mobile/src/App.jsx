import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { StoreProvider, useStore } from './store.jsx';
import { SESSION_EXPIRED } from './api.js';
import { isRtl, useLang } from './i18n.js';
import { MENU_ROOTS, MenuCtx, Rail, SideMenu, Toast } from './ui.jsx';
import { Splash, Loader, Welcome, Login, Passcode } from './screens/Onboarding.jsx';
import Home from './screens/Home.jsx';
import Assistant from './screens/Assistant.jsx';
import { Inbox, EditRequest, Done } from './screens/Workflow.jsx';
import { Folders, FileView, Upload, Review, EditMeta } from './screens/Folders.jsx';
import { Notifications, Settings } from './screens/More.jsx';
import NewRequest from './screens/NewRequest.jsx';
import AskAiChat from './screens/AskAiChat.jsx';
import { LiveFolders, LiveRepo, LiveUpload, LiveReview } from './screens/LiveFolders.jsx';
import { ToSign, SignDoc } from './screens/DocActions.jsx';
import { Agents, AgentTry } from './screens/Agents.jsx';
import Mcp from './screens/Mcp.jsx';

// Signed in → EZOFIS repository API screens; "Explore" → sample-data screens.
function ByMode({ live: Live, sample: Sample }) { const { live } = useStore(); return live ? <Live /> : <Sample />; }
import LiveWatcher from './LiveWatcher.jsx';

// Swiping right opens the side menu on top-level pages; not when the swipe starts in something that
// scrolls sideways (chip rows, folder strips), so those keep working.
function scrollsSideways(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
  }
  return false;
}

function Shell({ children }) {
  const loc = useLocation();
  const main = useRef(null);
  const isRoot = MENU_ROOTS.includes(loc.pathname);
  const nav = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = useCallback(() => setMenuOpen(true), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menu = useMemo(() => ({ isOpen: menuOpen, open: openMenu, close: closeMenu }), [menuOpen, openMenu, closeMenu]);
  useEffect(() => { setMenuOpen(false); }, [loc.pathname]);
  // Android back button closes the menu instead of leaving the screen or the app (see main.jsx)
  useEffect(() => {
    const onBack = (e) => { if (menuOpen) { e.preventDefault(); setMenuOpen(false); } };
    window.addEventListener('ezofis-back', onBack);
    return () => window.removeEventListener('ezofis-back', onBack);
  }, [menuOpen]);
  const touch = useRef(null);
  const onTouchStart = (e) => {
    const t = e.touches[0];
    const phone = window.innerWidth < 768;
    touch.current = phone && (menuOpen || (isRoot && !scrollsSideways(e.target))) ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchMove = (e) => {
    if (!touch.current) return;
    const t = e.touches[0];
    // Right to left (Arabic): the menu sits on the right, so the swipe is mirrored.
    const dx = (t.clientX - touch.current.x) * (isRtl() ? -1 : 1);
    const dy = Math.abs(t.clientY - touch.current.y);
    if (dy > 40) { touch.current = null; return; }
    if (!menuOpen && dx > 70) { touch.current = null; setMenuOpen(true); }
    else if (menuOpen && dx < -70) { touch.current = null; setMenuOpen(false); }
  };
  const { syncSession, showToast } = useStore();
  useEffect(() => { if (main.current) main.current.scrollTop = 0; }, [loc.pathname]);
  useEffect(() => { syncSession(); }, [syncSession]);
  // Token expired or revoked (any 401): back to sign-in.
  useEffect(() => {
    const onExpired = () => { syncSession(); showToast('Your session has ended. Sign in again.', { tone: 'bad' }); nav('/welcome', { replace: true }); };
    window.addEventListener(SESSION_EXPIRED, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
  }, [nav, syncSession, showToast]);
  return (
    <MenuCtx.Provider value={menu}>
      <div className="shell" onTouchStart={onTouchStart} onTouchMove={onTouchMove}>
        <Rail />
        <main className="main" ref={main}>{children}</main>
        <SideMenu open={menuOpen} onClose={closeMenu} />
        <Toast />
        <LiveWatcher />
      </div>
    </MenuCtx.Provider>
  );
}

function AppRoutes() {
  return (
    <Shell>
      <Routes>
        <Route path="home" element={<Assistant />} />
        <Route path="dashboard" element={<Home />} />
        <Route path="inbox" element={<Inbox />} />
        <Route path="inbox/:id" element={<Inbox />} />
        <Route path="inbox/:id/edit" element={<EditRequest />} />
        <Route path="done/:id" element={<Done />} />
        <Route path="new" element={<NewRequest />} />
        <Route path="new/:wfId" element={<NewRequest />} />
        <Route path="ask" element={<AskAiChat />} />
        <Route path="folders" element={<ByMode live={LiveFolders} sample={Folders} />} />
        <Route path="folders/r/:repoId" element={<LiveRepo />} />
        <Route path="sign" element={<ToSign />} />
        <Route path="sign/:id" element={<SignDoc />} />
        <Route path="folders/file/:id" element={<FileView />} />
        <Route path="upload" element={<ByMode live={LiveUpload} sample={Upload} />} />
        <Route path="review" element={<ByMode live={LiveReview} sample={Review} />} />
        <Route path="review/edit" element={<EditMeta />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="settings" element={<Settings />} />
        <Route path="settings/mcp" element={<Mcp />} />
        <Route path="agents" element={<Agents />} />
        <Route path="agents/:slug" element={<AgentTry />} />
        <Route path="*" element={<Navigate to="/app/home" replace />} />
      </Routes>
    </Shell>
  );
}

export default function App() {
  useLang(); // a new language re-renders every screen with its text (src/i18n.js)
  return (
    <StoreProvider>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Splash />} />
          <Route path="/loading" element={<Loader />} />
          <Route path="/welcome" element={<Welcome />} />
          <Route path="/login" element={<Login />} />
          <Route path="/passcode" element={<Passcode />} />
          <Route path="/app/*" element={<AppRoutes />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </StoreProvider>
  );
}
