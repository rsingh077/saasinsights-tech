/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{astro,html,js,jsx,md,mdx,svelte,ts,tsx,vue}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#60a5fa',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
          800: '#1e40af',
          900: '#1e3a8a',
          950: '#172554',
        },
        accent: {
          500: '#dc2626',
          600: '#b91c1c',
        },
        neutral: {
          0: '#ffffff',
          50: '#fafafa',
          100: '#f5f5f5',
          200: '#e5e5e5',
          300: '#d4d4d4',
          400: '#a3a3a3',
          500: '#737373',
          600: '#525252',
          700: '#404040',
          800: '#262626',
          900: '#171717',
          950: '#0a0a0a',
        },
        success: {
          500: '#16a34a',
        },
        warning: {
          500: '#f59e0b',
        },
        error: {
          500: '#dc2626',
        },
        info: {
          500: '#0ea5e9',
        },
      },
      fontFamily: {
        display: ['Inter Tight', 'Inter', 'system-ui', 'sans-serif'],
        body: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
        editorial: ['Source Serif 4', 'Georgia', 'serif'],
      },
      fontSize: {
        xs: ['clamp(0.70rem, 0.68rem + 0.10vw, 0.75rem)', { lineHeight: '1.5', letterSpacing: '0.02em' }],
        sm: ['clamp(0.81rem, 0.78rem + 0.15vw, 0.875rem)', { lineHeight: '1.5', letterSpacing: '0.01em' }],
        base: ['clamp(0.94rem, 0.90rem + 0.20vw, 1.00rem)', { lineHeight: '1.6' }],
        lg: ['clamp(1.06rem, 1.00rem + 0.30vw, 1.125rem)', { lineHeight: '1.6' }],
        xl: ['clamp(1.25rem, 1.15rem + 0.50vw, 1.50rem)', { lineHeight: '1.375' }],
        '2xl': ['clamp(1.50rem, 1.35rem + 0.75vw, 2.00rem)', { lineHeight: '1.2' }],
        '3xl': ['clamp(1.88rem, 1.65rem + 1.15vw, 2.50rem)', { lineHeight: '1.1' }],
        '4xl': ['clamp(2.25rem, 1.90rem + 1.75vw, 3.50rem)', { lineHeight: '1.1' }],
        '5xl': ['clamp(3.00rem, 2.40rem + 3.00vw, 5.00rem)', { lineHeight: '1.05' }],
      },
      spacing: {
        '0': '0',
        '1': '0.25rem',
        '2': '0.5rem',
        '3': '0.75rem',
        '4': '1rem',
        '5': '1.25rem',
        '6': '1.5rem',
        '8': '2rem',
        '10': '2.5rem',
        '12': '3rem',
        '16': '4rem',
        '20': '5rem',
        '24': '6rem',
        '32': '8rem',
      },
      maxWidth: {
        'sm': '640px',
        'md': '768px',
        'lg': '1024px',
        'xl': '1280px',
        '2xl': '1440px',
        'article': '40rem', // 640px for article content
        'comparison': '48rem', // 768px for comparison tables
      },
      borderRadius: {
        'btn': '6px',
        'card': '12px',
        'badge': '4px',
        'score': '50%',
      },
      boxShadow: {
        'card': '0 8px 30px -8px rgb(0 0 0 / 0.08)',
        'card-hover': '0 12px 40px -12px rgb(0 0 0 / 0.12)',
        'affiliate': '0 4px 14px -4px rgb(37 99 235 / 0.4)',
        'affiliate-hover': '0 6px 20px -4px rgb(37 99 235 / 0.5)',
        'mega-menu': '0 12px 24px -8px rgb(0 0 0 / 0.1)',
      },
      transitionDuration: {
        'fast': '100ms',
        'base': '200ms',
        'slow': '300ms',
      },
      transitionTimingFunction: {
        'ease': 'ease',
      },
    },
  },
  plugins: [],
};