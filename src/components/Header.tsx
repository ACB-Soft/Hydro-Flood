import React from 'react';
import { ChevronLeft } from 'lucide-react';

interface HeaderProps {
  activeTab: 'dashboard' | 'static-analysis' | 'about' | 'settings' | 'dxf-analysis' | 'dem-generator' | 'hydrodynamic-analysis' | 'watershed-analysis';
  setActiveTab: (tab: 'dashboard' | 'static-analysis' | 'about' | 'settings' | 'dxf-analysis' | 'dem-generator' | 'hydrodynamic-analysis' | 'watershed-analysis') => void;
  currentStep: number;
  setCurrentStep: React.Dispatch<React.SetStateAction<number>>;
  isSimulating: boolean;
  progress: number;
  simMethod?: 'hydraulic' | 'bathtub' | null;
}

const Header: React.FC<HeaderProps> = ({
  activeTab,
  setActiveTab,
  currentStep,
  setCurrentStep,
  isSimulating,
  progress,
  simMethod,
}) => {
  const handleBack = () => {
    if (activeTab === 'static-analysis' && currentStep === 5) {
      setCurrentStep(1);
    } else if (activeTab === 'dem-generator') {
      setActiveTab('dxf-analysis');
    } else {
      setActiveTab('dashboard');
      setCurrentStep(1);
    }
  };

  const getPageTitle = () => {
    switch (activeTab) {
      case 'settings':
        return 'Uygulama Ayarları';
      case 'about':
        return 'Yardım & Hakkında';
      case 'dxf-analysis':
        return 'CAD Dosya Analizleri';
      case 'dem-generator':
        return 'Sayısal Yükseklik Modeli (DEM) Üretici';
      case 'hydrodynamic-analysis':
        return 'Hidrodinamik Taşkın Analizi';
      case 'watershed-analysis':
        return 'Havza Analizleri';
      case 'static-analysis':
        if (currentStep === 5) {
          return 'Statik Taşkın Analizi Sonucu';
        }
        return simMethod === 'bathtub' ? 'Statik Taşkın Analizi' : 'Hidrodinamik Taşkın Analizi';
      default:
        return '';
    }
  };

  return (
    <header className="w-full shrink-0 z-50 bg-slate-200 border-b border-slate-300 shadow-sm px-2 sm:px-4 lg:px-6 py-3 sm:py-3.5 text-slate-900">
      <div className="w-full max-w-[1920px] mx-auto flex items-center justify-between">
        <div className="flex items-center gap-3 sm:gap-4">
          {activeTab !== 'dashboard' && (
            <button
              onClick={handleBack}
              className="p-2 bg-white hover:bg-slate-100 rounded-xl transition-colors text-slate-700 border border-slate-300 shadow-sm"
              title="Geri Dön"
            >
              <ChevronLeft size={20} />
            </button>
          )}
          <h1 className="text-xl sm:text-2xl font-display font-bold text-slate-900 tracking-tight">
            {getPageTitle()}
          </h1>

          {isSimulating && (
            <div className="hidden sm:flex items-center gap-3 bg-blue-100 px-4 py-2 rounded-xl border border-blue-300 animate-pulse ml-4">
              <div className="w-2 h-2 bg-blue-600 rounded-full animate-ping" />
              <span className="text-xs font-bold text-blue-700">Simülasyon Çalışıyor... %{Math.round(progress)}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          {isSimulating && (
            <div className="sm:hidden flex items-center gap-2 bg-blue-100 p-2 rounded-lg border border-blue-300">
              <div className="w-2 h-2 bg-blue-600 rounded-full animate-ping" />
              <span className="text-[10px] font-bold text-blue-700">%{Math.round(progress)}</span>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Header;
