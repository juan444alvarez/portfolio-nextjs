import Image from "next/image";
import img1 from "../../public/image-1.jpg";
import img2 from "../../public/image-2.jpg";
import img3 from "../../public/image-3.jpg";
import img4 from "../../public/image-4.jpg";

export default function About() {
  return (
    <main className="flex flex-col gap-4">
      <p>about me: 28yr old interested in design, code, music, and psychology</p>

      <Image src={img1} alt="" width={img2.width / 7} className="h-auto" loading="eager" />

      <div className="flex flex-wrap gap-4">
        <Image src={img2} alt="" width={img2.width / 7} className="h-auto" />
        <Image src={img3} alt="" width={img3.width / 7} className="h-auto" />
        <Image src={img4} alt="" width={img4.width / 5.5} className="h-auto" />
      </div>
    </main>
  );
}