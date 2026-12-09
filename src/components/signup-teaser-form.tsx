"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PillButton } from "@/components/ui/pill-button";
import { cn } from "@/lib/utils";

export interface SignupTeaserFormProps {
  className?: string;
}

export function SignupTeaserForm({ className }: SignupTeaserFormProps) {
  const router = useRouter();
  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [role, setRole] = React.useState("student");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const queryParams = new URLSearchParams({
      name: fullName,
      email: email,
      phone: phone,
      role: role,
    });
    router.push(`/register?${queryParams.toString()}`);
  };

  return (
    <div
      className={cn(
        "bg-white border border-[#DCEAD2] rounded-3xl p-6 sm:p-8 md:p-10 max-w-lg mx-auto shadow-[0_14px_40px_-14px_rgba(23,61,50,0.10)]",
        className
      )}
    >
      {/* Form Header */}
      <div className="text-center sm:text-left mb-6 sm:mb-8">
        <h2 className="font-heading text-2xl sm:text-3xl font-bold text-foreground tracking-tight">
          Start Your Journey
        </h2>
        <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
          Create your free account and take the first step toward career readiness.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Full Name Field */}
        <div className="space-y-2">
          <Label htmlFor="fullName" className="text-foreground text-sm font-medium">
            Full Name
          </Label>
          <Input
            id="fullName"
            type="text"
            required
            placeholder="John Doe"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="h-11 bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32] placeholder:text-[#173D32]/45 focus-visible:border-[#173D32] focus-visible:ring-[#A3D977]/50 rounded-xl px-4 text-sm"
          />
        </div>

        {/* Email Field */}
        <div className="space-y-2">
          <Label htmlFor="email" className="text-foreground text-sm font-medium">
            Email Address
          </Label>
          <Input
            id="email"
            type="email"
            required
            placeholder="john@university.edu"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-11 bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32] placeholder:text-[#173D32]/45 focus-visible:border-[#173D32] focus-visible:ring-[#A3D977]/50 rounded-xl px-4 text-sm"
          />
        </div>

        {/* Phone Field */}
        <div className="space-y-2">
          <Label htmlFor="phone" className="text-foreground text-sm font-medium">
            Phone Number
          </Label>
          <Input
            id="phone"
            type="tel"
            placeholder="+1 (555) 000-0000"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="h-11 bg-[#FAFAF5] border-[#DCEAD2] text-[#173D32] placeholder:text-[#173D32]/45 focus-visible:border-[#173D32] focus-visible:ring-[#A3D977]/50 rounded-xl px-4 text-sm"
          />
        </div>

        {/* Submit / Register PillButton */}
        <div className="pt-2">
          <PillButton
            type="submit"
            variant="primary"
            size="lg"
            className="w-full text-center justify-center font-bold text-base shadow-lg shadow-primary/20 cursor-pointer"
          >
            Register Now
          </PillButton>
        </div>
      </form>
    </div>
  );
}

export default SignupTeaserForm;
