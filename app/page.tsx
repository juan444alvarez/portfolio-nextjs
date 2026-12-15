import Shoreline from "./components/Shoreline";

export const metadata = { title: "Juan Alvarez" };

export default function Home() {
  return (
    <main
      className="flex flex-1 flex-col"
      style={{ background: "linear-gradient(180deg, #08131D 0%, #0D1B24 55%, #1F2A2C 80%, #3A3128 100%)" }}
    >
      <div className="mx-auto flex w-full max-w-[928px] flex-1 flex-col pb-8">
        <div className="relative flex-1 overflow-hidden">
          <div className="absolute inset-0">
            <Shoreline />
          </div>
        </div>
      </div>
    </main>
  );
}