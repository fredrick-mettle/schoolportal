import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        navy: {
          950: "#0b1d33",
          900: "#142b4a",
          800: "#19385e",
        },
        brand: {
          50: "#eff6ff",
          100: "#dbeafe",
          500: "#2563eb",
          600: "#1d4ed8",
        },
        teal: {
          500: "#14b8a6",
          600: "#0d9488",
        },
      },
      boxShadow: {
        soft: "0 12px 36px rgba(15, 35, 62, 0.08)",
      },
    },
  },
  plugins: [],
};

export default config;
