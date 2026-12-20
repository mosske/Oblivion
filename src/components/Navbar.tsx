import React, { useState } from "react";
import { Search, LogIn, LogOut, X, Check } from "lucide-react";
import { User, NavTab } from "../types";
import { FullAppDesignConfig, FULL_APP_DESIGNS } from "../utils/appDesignThemes";
import { OblivionLogo } from "./OblivionLogo";

export interface NavbarProps {
  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  user: User | null;
  onOpenAuthModal: () => void;
  onLogout: () => void;
  designConfig: FullAppDesignConfig;
  onLogoClick?: () => void;
}

/**
 * Account avatar that degrades gracefully: if the picture URL fails to load
 * (e.g. a Google CDN image the WebView refuses), show the initials instead of
 * a broken-image glyph.
 */
const AvatarImg: React.FC<{ src: string; name?: string; className?: string; textSizeClass?: string }> = ({
  src,
  name,
  className,
  textSizeClass = "text-xs",
}) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className={`${textSizeClass} font-bold text-white`}>
        {(name || "U")[0].toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={name || "User"}
      className={className}
      onError={() => setFailed(true)}
    />
  );
};

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  setActiveTab,
  user,
  onOpenAuthModal,
  onLogout,
  designConfig = FULL_APP_DESIGNS["designer"],
  onLogoClick,
}) => {
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);

  const isHardRock =
    designConfig.id === "hard-rock" ||
    Boolean(designConfig.isHardRock) ||
    designConfig.themePreset === "hard-rock" ||
    designConfig.id === "sugar-time-jazz";

  return (
    <header
      className={`top-navbar sticky top-0 z-40 h-14 sm:h-16 flex items-center justify-between px-4 sm:px-6 shrink-0 shadow-xs backdrop-blur-2xl transition-all ${
        designConfig.headerBg || "bg-[#141216]/80 border-b border-white/10"
      }`}
    >
      {/* Brand / Logo */}
      <div
        className="flex items-center gap-2.5 cursor-pointer group"
        onClick={() => {
          if (onLogoClick) onLogoClick();
          else setActiveTab("home");
        }}
      >
        <OblivionLogo size={34} designId={designConfig.id} withAura animated />
        <div className="flex items-baseline gap-1">
          <span className={`text-sm font-extrabold tracking-widest ${designConfig.textPrimary}`}>
            OBLIVION
          </span>
          <span className={`text-[9px] font-bold tracking-[0.18em] ${designConfig.accentText} hidden sm:inline`}>
            MUSIC
          </span>
        </div>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-2 sm:gap-3">
        {/* Top Search Button (Magnifying Glass Icon) */}
        <button
          id="top-header-search-btn"
          onClick={() => {
            setActiveTab("search");
          }}
          className={`search-button flex items-center justify-center transition-all ${
            isHardRock
              ? "w-9 h-9 sm:w-10 sm:h-10 rounded-full shadow-md active:scale-95 border-none"
              : `gap-2 px-3.5 py-2 rounded-xl ${
                  activeTab === "search"
                    ? `${designConfig.btnPrimary} text-white shadow-md`
                    : `${designConfig.btnSecondary} ${designConfig.textPrimary} hover:scale-105 active:scale-95 border border-zinc-300/80`
                }`
          }`}
          style={
            isHardRock
              ? {
                  background: "linear-gradient(135deg, #E024B3 0%, #800F5E 50%, #2A0520 100%)",
                  color: "#FFFFFF",
                  borderRadius: "9999px",
                  border: "none",
                  boxShadow: "0 0 12px rgba(224, 36, 179, 0.4), inset 0 1px 1px rgba(255, 255, 255, 0.3)",
                }
              : undefined
          }
          title="Search music, albums, artists"
        >
          <Search
            className={isHardRock ? "w-4 h-4 sm:w-4.5 sm:h-4.5" : "w-4 h-4"}
            style={isHardRock ? { color: "#FFFFFF", stroke: "#FFFFFF" } : undefined}
          />
          {!isHardRock && <span className="text-xs font-semibold hidden sm:inline">Search</span>}
        </button>

        {/* User Auth Section */}
        {!user?.isLoggedIn ? (
          <button
            id="top-header-signin-btn"
            onClick={onOpenAuthModal}
            className={`btn-signin px-4 py-2 rounded-xl ${designConfig.btnPrimary} text-xs font-bold shadow-md hover:scale-105 active:scale-95 transition-all flex items-center gap-1.5`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In</span>
          </button>
        ) : (
          <div className="relative">
            <button
              id="top-header-user-avatar-btn"
              onClick={() => setIsUserMenuOpen((prev) => !prev)}
              className="w-9 h-9 rounded-full overflow-hidden shadow-md hover:scale-105 active:scale-95 transition-transform flex items-center justify-center bg-zinc-800 focus:outline-none user-avatar-ring"
              title={user.name || user.email || "Account Profile"}
            >
              {user.picture ? (
                <AvatarImg
                  src={user.picture}
                  name={user.name || user.email}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-xs font-bold text-white">
                  {(user.name || user.email || "U")[0].toUpperCase()}
                </span>
              )}
            </button>

            {/* Account Pop-Up Window */}
            {isUserMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsUserMenuOpen(false)}
                />
                <div className="absolute right-0 top-12 z-50 w-72 bg-white border border-zinc-200 rounded-3xl shadow-2xl p-5 space-y-4 animate-fade-in text-left select-none ring-1 ring-black/5">
                  {/* Header with Close X */}
                  <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-500 font-bold">
                      Account Profile
                    </span>
                    <button
                      onClick={() => setIsUserMenuOpen(false)}
                      className="p-1 rounded-full text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors"
                      title="Close"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* User Info */}
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-full overflow-hidden shrink-0 shadow-sm bg-zinc-800 flex items-center justify-center user-avatar-ring">
                      {user.picture ? (
                        <AvatarImg
                          src={user.picture}
                          name={user.name || user.email}
                          className="w-full h-full object-cover"
                          textSizeClass="text-sm"
                        />
                      ) : (
                        <span className="text-sm font-bold text-white">
                          {(user.name || user.email || "U")[0].toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-bold text-zinc-900 truncate">{user.name || "Google User"}</h4>
                      <p className="text-xs text-zinc-600 truncate font-medium">{user.email}</p>
                      <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-mono font-bold border border-emerald-300">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                        YouTube Synced
                      </span>
                    </div>
                  </div>

                  {/* Sign Out Button */}
                  <button
                    id="user-menu-signout-btn"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full py-2.5 px-4 bg-red-50 hover:bg-red-100 active:bg-red-200 text-red-700 font-bold text-xs rounded-2xl border border-red-200 flex items-center justify-center gap-2 transition-all shadow-sm hover:scale-[1.02]"
                  >
                    <LogOut className="w-4 h-4 text-red-600" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
