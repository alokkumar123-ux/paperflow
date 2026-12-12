import ShopQrCode from "@/components/ShopQrCode";

const url = "https://paperflow-dev.vercel.app/shop/LrcWSIpRWSWqP0uy7Qpl";

export default function QrCheck() {
  return <><ShopQrCode url={url} shopName="campus" />
    <ShopQrCode url={url} shopName="Campus Print and Document Center North Campus Stationery and Photocopy Services" /></>;
}